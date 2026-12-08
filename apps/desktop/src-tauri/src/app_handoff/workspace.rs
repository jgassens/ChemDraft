use super::{temp_files, wire::Extension};
use sha2::{Digest, Sha256};
use std::{
    fs, io,
    path::{Component, Path, PathBuf},
    time::SystemTime,
};

#[derive(Debug, PartialEq, Eq)]
struct FileStamp {
    identity: (u64, u64),
    modified: SystemTime,
    size: u64,
    #[cfg(unix)]
    changed: (i64, i64),
}

impl FileStamp {
    fn read(path: &Path) -> io::Result<Self> {
        let file = temp_files::open_plain_file(path)?;
        let metadata = file.metadata()?;
        #[cfg(unix)]
        use std::os::unix::fs::MetadataExt;
        #[cfg(unix)]
        let identity = (metadata.dev(), metadata.ino());
        #[cfg(windows)]
        let identity = windows_file_identity(&file)?;
        Ok(Self {
            identity,
            modified: metadata.modified()?,
            size: metadata.len(),
            #[cfg(unix)]
            changed: (metadata.ctime(), metadata.ctime_nsec()),
        })
    }
}

#[cfg(windows)]
fn windows_file_identity(file: &fs::File) -> io::Result<(u64, u64)> {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Storage::FileSystem::{
        GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION,
    };

    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    // The handle stays live for the call, and info is a writable output structure.
    if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok((
        u64::from(info.dwVolumeSerialNumber),
        (u64::from(info.nFileIndexHigh) << 32) | u64::from(info.nFileIndexLow),
    ))
}

pub(super) struct Output {
    path: PathBuf,
    stamp: FileStamp,
}

impl Output {
    pub(super) fn capture(
        directory: &Path,
        reported: &Path,
        extension: Extension,
    ) -> Result<Self, &'static str> {
        let path = output(directory, reported, extension)?;
        let stamp = FileStamp::read(&path).map_err(|_| "could not be verified")?;
        Ok(Self { path, stamp })
    }

    pub(super) fn verify(&self, directory: &Path, extension: Extension) -> Option<&Path> {
        let path = output(directory, &self.path, extension).ok()?;
        (path == self.path && FileStamp::read(&path).is_ok_and(|stamp| stamp == self.stamp))
            .then_some(&self.path)
    }

    pub(super) fn relative_path(&self, directory: &Path) -> Option<String> {
        let relative = self.path.strip_prefix(directory).ok()?;
        // The wire path uses forward slashes on both platforms.
        Some(
            relative
                .components()
                .map(|part| part.as_os_str().to_str())
                .collect::<Option<Vec<_>>>()?
                .join("/"),
        )
    }
}

pub(super) const ROOT_NAME: &str = if cfg!(windows) {
    "companion-workspaces-v2"
} else {
    "companion-workspaces"
};

pub(super) fn prepare(app_data: &Path, plugin_id: &str, companion_id: &str) -> io::Result<PathBuf> {
    if !super::plugin_id_valid(plugin_id) || !super::wire::id(companion_id) {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    fs::create_dir_all(app_data)?;
    let mut directory = app_data.canonicalize()?;
    // A fixed-length component preserves exact ID identity on case-insensitive filesystems and
    // avoids Windows device names and long manifest IDs.
    let mut hash = Sha256::new();
    hash.update(plugin_id);
    hash.update([0]);
    hash.update(companion_id);
    let key = format!("{:x}", hash.finalize());
    for component in [ROOT_NAME, &key] {
        directory.push(component);
        match temp_files::private_dir(&directory, false) {
            Ok(()) => {}
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
            Err(error) => return Err(error),
        }
        temp_files::safe_dir(&directory)?;
        if directory.canonicalize()? != directory {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
    }
    Ok(directory)
}

pub(super) fn attempt(directory: &Path) -> io::Result<PathBuf> {
    temp_files::safe_dir(directory)?;
    if directory.canonicalize()? != directory {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    let path = directory.join(temp_files::nonce()?);
    temp_files::private_dir(&path, false)?;
    Ok(path)
}

pub(super) fn output(
    directory: &Path,
    path: &Path,
    extension: Extension,
) -> Result<PathBuf, &'static str> {
    if !path.is_absolute() {
        return Err("must be an absolute file path");
    }
    validate_reported_components(path)?;
    // Anchor the reported path before touching the filesystem. In particular, an unrelated UNC
    // path from Windows stdout must never cause a network lookup.
    let relative =
        relative_path(directory, path).ok_or("points outside the companion workspace")?;
    if !relative.components().all(|component| {
        matches!(component, Component::Normal(name) if name.to_str().is_some_and(|name| {
            !name.chars().any(temp_files::unsafe_name_char)
                && !(cfg!(windows) && (name.ends_with(['.', ' ']) || temp_files::reserved_name(name)))
        }))
    }) {
        return Err("contains an unsafe path component");
    }
    if !is_current(directory) {
        return Err("could not be checked because the companion workspace changed");
    }
    let file =
        temp_files::plain_path(directory, relative, false).map_err(|error| match error.kind() {
            io::ErrorKind::NotFound => "does not point to an existing file",
            io::ErrorKind::PermissionDenied => {
                "uses a link or an inaccessible path in the companion workspace"
            }
            _ => "does not point to a regular file in the companion workspace",
        })?;
    if !file
        .extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| ext.eq_ignore_ascii_case(extension.as_str()))
    {
        return Err("does not have the declared file extension");
    }
    Ok(file)
}

/// Refuses traversal anywhere in the reported path, before containment is checked. The portable
/// output-name rules apply only below the workspace (`output`): the folders above it belong to
/// the host and may use any name the filesystem allows, such as `Lab? Data` on macOS.
fn validate_reported_components(path: &Path) -> Result<(), &'static str> {
    if path
        .components()
        .enumerate()
        .any(|(index, component)| match component {
            Component::ParentDir => true,
            Component::CurDir => index > 0,
            Component::Normal(_) | Component::Prefix(_) | Component::RootDir => false,
        })
    {
        return Err("contains an unsafe path component");
    }
    Ok(())
}

pub(super) fn is_current(directory: &Path) -> bool {
    temp_files::safe_dir(directory).is_ok()
        && directory.canonicalize().is_ok_and(|path| path == directory)
}

#[cfg(windows)]
use super::windows_process::relative_path;

#[cfg(not(windows))]
fn relative_path<'a>(directory: &Path, path: &'a Path) -> Option<&'a Path> {
    path.strip_prefix(directory).ok()
}

#[cfg(test)]
mod tests {
    use super::validate_reported_components;
    use std::path::Path;

    #[test]
    fn parent_component_is_rejected_before_workspace_containment() {
        let path = Path::new("/workspace/../escaped.cif");
        assert_eq!(
            validate_reported_components(path),
            Err("contains an unsafe path component")
        );
    }

    #[test]
    fn host_folder_names_are_not_held_to_the_output_name_rules() {
        // Names the portable output rules refuse, in folders the host owns above a workspace.
        #[cfg(unix)]
        let path = Path::new("/Volumes/Lab? Data/a<b>|*\"/workspace/out.cif");
        #[cfg(windows)]
        let path = Path::new(r"\\?\C:\Lab Data.\Notes \CON\workspace\out.cif");
        assert_eq!(validate_reported_components(path), Ok(()));
    }
}
