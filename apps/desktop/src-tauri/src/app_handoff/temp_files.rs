use super::{
    runner::PinnedFolder,
    wire::{input_name, Extension, NamedInputs},
};
use std::{
    fs::{self, File, Metadata, OpenOptions},
    io::{self, Read, Write},
    path::{Component, Path, PathBuf},
    time::{Duration, SystemTime},
};

// Earlier Windows builds created this root with the parent's inherited ACL.
pub(super) const ROOT_NAME: &str = if cfg!(windows) {
    "handoff-v2"
} else {
    "handoff"
};

pub(super) fn nonce() -> io::Result<String> {
    let mut bytes = [0u8; 16];
    getrandom::fill(&mut bytes).map_err(|error| io::Error::other(error.to_string()))?;
    Ok(bytes.iter().map(|byte| format!("{byte:02x}")).collect())
}

pub(super) fn unsafe_name_char(ch: char) -> bool {
    ch.is_control() || matches!(ch, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*')
}

pub(super) fn reserved_name(name: &str) -> bool {
    let first = name
        .split('.')
        .next()
        .unwrap_or_default()
        .trim_end()
        .to_ascii_lowercase();
    matches!(
        first.as_str(),
        "con" | "prn" | "aux" | "nul" | "conin$" | "conout$"
    ) || first
        .strip_prefix("com")
        .or_else(|| first.strip_prefix("lpt"))
        .is_some_and(|suffix| {
            matches!(
                suffix,
                "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
            )
        })
}

pub(super) fn safe_name(name: &str) -> String {
    let mut stem = String::new();
    for ch in name.chars().filter(|ch| !unsafe_name_char(*ch)) {
        if stem.len() + ch.len_utf8() > 250 {
            break;
        }
        stem.push(ch);
    }
    let stem = stem.trim_end_matches(['.', ' ']);
    if stem.is_empty() || reserved_name(stem) {
        "handoff".into()
    } else {
        stem.into()
    }
}

pub(super) fn reparse(metadata: &Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;
        metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
    }
    #[cfg(not(windows))]
    {
        metadata.file_type().is_symlink()
    }
}

pub(super) fn plain_path(root: &Path, relative: &Path, directory: bool) -> io::Result<PathBuf> {
    if relative.as_os_str().is_empty()
        || !relative
            .components()
            .all(|part| matches!(part, Component::Normal(_)))
    {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    let mut path = root.to_owned();
    for component in relative.components() {
        path.push(component);
        if reparse(&fs::symlink_metadata(&path)?) {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
    }
    let metadata = fs::symlink_metadata(&path)?;
    let canonical = path.canonicalize()?;
    if !canonical.starts_with(root)
        || !(if directory {
            metadata.is_dir()
        } else {
            metadata.is_file()
        })
    {
        return Err(io::ErrorKind::InvalidData.into());
    }
    Ok(canonical)
}

#[cfg(not(windows))]
pub(super) fn private_dir(path: &Path, recursive: bool) -> io::Result<()> {
    let mut builder = fs::DirBuilder::new();
    builder.recursive(recursive);
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder.create(path)
}

#[cfg(windows)]
pub(super) fn private_dir(path: &Path, recursive: bool) -> io::Result<()> {
    if recursive {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)?;
        }
    }
    match super::consent::create_private_dir(path) {
        Err(error) if recursive && error.kind() == io::ErrorKind::AlreadyExists => Ok(()),
        result => result,
    }
}

pub(super) fn plain_dir(path: &Path) -> io::Result<()> {
    let metadata = fs::symlink_metadata(path)?;
    if !metadata.is_dir() || reparse(&metadata) {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    #[cfg(unix)]
    require_private_owner(&metadata)?;
    Ok(())
}

pub(super) fn safe_dir(path: &Path) -> io::Result<()> {
    plain_dir(path)?;
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        use windows_sys::Win32::Storage::FileSystem::{
            FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT,
        };
        let directory = OpenOptions::new()
            .read(true)
            .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
            .open(path)?;
        let meta = directory.metadata()?;
        if !meta.is_dir() || reparse(&meta) {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        super::consent::require_private_directory_acl(&directory)?;
    }
    Ok(())
}

#[cfg(unix)]
pub(super) fn require_private_owner(metadata: &Metadata) -> io::Result<()> {
    use std::os::unix::fs::MetadataExt;
    // geteuid takes no pointers and has no failure mode.
    if metadata.uid() != unsafe { libc::geteuid() } || metadata.mode() & 0o077 != 0 {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    Ok(())
}

pub(super) fn open_plain_file(path: &Path) -> io::Result<File> {
    open_plain_with(path, &mut OpenOptions::new())
}

pub(super) fn open_plain_with(path: &Path, options: &mut OpenOptions) -> io::Result<File> {
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        use windows_sys::Win32::Storage::FileSystem::FILE_FLAG_OPEN_REPARSE_POINT;
        options.custom_flags(FILE_FLAG_OPEN_REPARSE_POINT);
    }
    let file = options.open(path)?;
    let metadata = file.metadata()?;
    if !metadata.is_file() || reparse(&metadata) {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    Ok(file)
}

#[cfg(not(windows))]
pub(super) fn create_file(path: &Path) -> io::Result<File> {
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    options.open(path)
}

#[cfg(windows)]
pub(super) use super::consent::create_private as create_file;

pub(super) fn read_bounded(path: &Path, maximum: usize) -> io::Result<Vec<u8>> {
    read_bounded_file(open_plain_file(path)?, maximum)
}

pub(super) fn read_bounded_file(file: File, maximum: usize) -> io::Result<Vec<u8>> {
    let mut bytes = Vec::new();
    file.take((maximum + 1) as u64).read_to_end(&mut bytes)?;
    if bytes.len() > maximum {
        return Err(io::ErrorKind::InvalidData.into());
    }
    Ok(bytes)
}

pub(super) struct TempFiles {
    pub root: PathBuf,
    pub stem: String,
    pub(super) pin: PinnedFolder,
    keep: bool,
}

impl TempFiles {
    pub(super) fn new(cache: &Path, plugin_id: &str) -> io::Result<Self> {
        if !super::plugin_id_valid(plugin_id) {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        let handoff = cache.join(ROOT_NAME);
        private_dir(&handoff, true)?;
        safe_dir(&handoff)?;
        let plugin_dir = handoff.join(plugin_id);
        private_dir(&plugin_dir, true)?;
        safe_dir(&plugin_dir)?;
        let random = nonce()?;
        let stem = format!("cdx_{}", nonce()?);
        let root = plugin_dir.canonicalize()?.join(&random);
        private_dir(&root, false)?;
        let pin = PinnedFolder::capture(&root)?;
        Ok(Self {
            root,
            stem,
            pin,
            keep: false,
        })
    }

    pub(super) fn write(
        &self,
        name: &str,
        extension: Extension,
        text: &str,
    ) -> io::Result<PathBuf> {
        self.write_text(name, extension.as_str(), text)
    }

    fn write_text(&self, name: &str, extension: &str, text: &str) -> io::Result<PathBuf> {
        let path = self.root.join(format!("{}.{extension}", safe_name(name)));
        create_file(&path)?.write_all(text.as_bytes())?;
        Ok(path)
    }

    pub(super) fn write_named_inputs(&self, inputs: &NamedInputs) -> io::Result<()> {
        for (name, input) in inputs {
            if !input_name(name) {
                return Err(io::ErrorKind::InvalidInput.into());
            }
            self.write_text(name, input.extension.as_str(), &input.text)?;
        }
        Ok(())
    }

    pub(super) fn keep_for_open_app(&mut self) {
        self.keep = true;
    }
}

impl Drop for TempFiles {
    fn drop(&mut self) {
        if !self.keep {
            remove_pinned_folder(&self.root, &self.pin);
        }
    }
}

fn cleanup_identity(pin: &PinnedFolder) -> String {
    let (volume, file) = pin.identity;
    format!("{volume:016x}{file:016x}")
}

fn remove_pinned_folder(path: &Path, pin: &PinnedFolder) {
    // A link in the handoff or plugin directory can still resolve to the original run folder.
    let verify = |path: &Path| -> io::Result<()> {
        let plugin = path.parent().ok_or(io::ErrorKind::InvalidInput)?;
        plain_dir(plugin.parent().ok_or(io::ErrorKind::InvalidInput)?)?;
        plain_dir(plugin)?;
        pin.verify(path).map(drop)
    };
    if let Err(error) = verify(path) {
        eprintln!(
            "Leaving the changed or inaccessible companion run folder at {}: {error}",
            path.display()
        );
        return;
    }
    // Detach the entry from the name given to the companion before recursive removal.
    // Recheck the detached entry in case the name was exchanged during the rename.
    let remove = || -> io::Result<()> {
        let detached =
            path.with_file_name(format!(".cleanup-{}-{}", nonce()?, cleanup_identity(pin)));
        fs::rename(path, &detached)?;
        verify(&detached).map_err(|error| {
            io::Error::other(format!(
                "Leaving the changed or inaccessible folder at {}: {error}",
                detached.display()
            ))
        })?;
        fs::remove_dir_all(detached)
    };
    if let Err(error) = remove() {
        eprintln!(
            "Could not clean up the companion run folder at {}: {error}",
            path.display()
        );
    }
}

pub(super) fn clean(cache: &Path, now: SystemTime) {
    let root = cache.join(ROOT_NAME);
    if safe_dir(&root).is_err() {
        return;
    }
    let Ok(plugins) = fs::read_dir(root) else {
        return;
    };
    for plugin in plugins.flatten() {
        if plugin
            .file_name()
            .to_str()
            .is_none_or(|id| !super::plugin_id_valid(id))
            || safe_dir(&plugin.path()).is_err()
        {
            continue;
        }
        let Ok(directories) = fs::read_dir(plugin.path()) else {
            continue;
        };
        // A retry detaches the entry under a fresh name. Visit each candidate once per sweep.
        let directories: Vec<_> = directories.flatten().collect();
        for directory in directories {
            let name = directory.file_name();
            let Some(name) = name.to_str() else {
                continue;
            };
            let detached = name
                .strip_prefix(".cleanup-")
                .and_then(|rest| rest.split_once('-'));
            let nonce = detached.map_or(name, |(nonce, _)| nonce);
            if nonce.len() != 32 || !nonce.bytes().all(|ch| ch.is_ascii_hexdigit()) {
                continue;
            }
            let path = directory.path();
            let Ok(pin) = PinnedFolder::capture(&path) else {
                continue;
            };
            let eligible = match detached {
                // A replacement at the detached name must survive even a later sweep.
                Some((_, identity)) => cleanup_identity(&pin) == identity,
                None => pin
                    .metadata()
                    .and_then(|meta| meta.modified())
                    .ok()
                    .and_then(|time| now.duration_since(time).ok())
                    .is_some_and(|age| age >= Duration::from_secs(86400)),
            };
            if eligible {
                remove_pinned_folder(&path, &pin);
            }
        }
    }
}

#[cfg(test)]
pub(super) struct TestDirectory(pub PathBuf);

#[cfg(test)]
impl TestDirectory {
    pub fn new() -> Self {
        let path = std::env::temp_dir().join(nonce().unwrap());
        fs::create_dir(&path).unwrap();
        Self(path)
    }
}

#[cfg(test)]
impl Drop for TestDirectory {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::app_handoff::workspace;

    const PLUGIN: &str = "org.test.private";

    #[test]
    fn sweep_recovers_the_same_detached_directory_after_a_removal_failure() {
        let parent = TestDirectory::new();
        let temp = TempFiles::new(&parent.0, PLUGIN).unwrap();
        let plugin = temp.root.parent().unwrap().to_owned();
        let blocked = temp.root.join("blocked");
        fs::create_dir(&blocked).unwrap();
        fs::write(blocked.join("input"), b"handoff").unwrap();
        #[cfg(unix)]
        let restore = {
            use std::os::unix::fs::PermissionsExt;
            let permissions = fs::metadata(&blocked).unwrap().permissions();
            fs::set_permissions(&blocked, fs::Permissions::from_mode(0o500)).unwrap();
            |path| fs::set_permissions(path, permissions).unwrap()
        };
        #[cfg(windows)]
        let restore = {
            let acl = |path: &Path, arguments: &[&str]| {
                assert!(std::process::Command::new("icacls")
                    .arg(path)
                    .args(arguments)
                    .status()
                    .unwrap()
                    .success());
            };
            // Deny listing this nonempty child so recursive removal fails after the rename.
            acl(&blocked, &["/deny", "*S-1-1-0:(RD)"]);
            move |path: PathBuf| acl(&path, &["/remove:d", "*S-1-1-0"])
        };
        drop(temp);
        let mut entries = fs::read_dir(&plugin).unwrap();
        let detached = entries.next().unwrap().unwrap();
        assert!(entries.next().is_none());
        drop(entries);
        assert!(detached
            .file_name()
            .to_str()
            .unwrap()
            .starts_with(".cleanup-"));
        let detached = detached.path();
        restore(detached.join("blocked"));

        let saved = plugin.join("saved");
        fs::rename(&detached, &saved).unwrap();
        private_dir(&detached, false).unwrap();
        fs::write(detached.join("keep"), b"replacement").unwrap();
        let later = SystemTime::now() + Duration::from_secs(86401);
        clean(&parent.0, later);
        assert_eq!(fs::read(detached.join("keep")).unwrap(), b"replacement");
        fs::remove_dir_all(&detached).unwrap();
        fs::rename(&saved, &detached).unwrap();
        clean(&parent.0, later);
        assert!(fs::read_dir(plugin).unwrap().next().is_none());
    }

    #[test]
    fn drop_preserves_a_replacement_directory_and_its_contents() {
        let parent = TestDirectory::new();
        let temp = TempFiles::new(&parent.0, PLUGIN).unwrap();
        let root = temp.root.clone();
        fs::rename(&root, root.with_file_name("saved")).unwrap();
        private_dir(&root, false).unwrap();
        let marker = root.join("keep");
        fs::write(&marker, b"replacement").unwrap();
        drop(temp);
        assert_eq!(fs::read(marker).unwrap(), b"replacement");
    }

    #[test]
    fn drop_preserves_a_replacement_directory_link_even_to_the_original() {
        let parent = TestDirectory::new();
        let temp = TempFiles::new(&parent.0, PLUGIN).unwrap();
        let root = temp.root.clone();
        let saved = root.with_file_name("saved");
        fs::write(root.join("keep"), b"original").unwrap();
        fs::rename(&root, &saved).unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(&saved, &root).unwrap();
        #[cfg(windows)]
        crate::local_engine::handoff_test_junction(&saved, &root).unwrap();
        drop(temp);
        assert!(reparse(&fs::symlink_metadata(root).unwrap()));
        assert_eq!(fs::read(saved.join("keep")).unwrap(), b"original");
    }

    #[test]
    fn cleanup_does_not_follow_a_link_to_the_original_plugin_directory() {
        let parent = TestDirectory::new();
        let mut temp = TempFiles::new(&parent.0, PLUGIN).unwrap();
        let root = temp.root.clone();
        temp.keep_for_open_app();
        drop(temp);
        let plugin = root.parent().unwrap();
        let saved = plugin.with_file_name("saved");
        fs::rename(plugin, &saved).unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(&saved, plugin).unwrap();
        #[cfg(windows)]
        crate::local_engine::handoff_test_junction(&saved, plugin).unwrap();
        let original = saved.join(root.file_name().unwrap());
        remove_pinned_folder(&root, &PinnedFolder::capture(&original).unwrap());
        assert!(original.is_dir());
    }

    #[cfg(unix)]
    #[test]
    fn temporary_and_workspace_directories_are_0700_and_handoff_files_are_0600() {
        use std::os::unix::fs::PermissionsExt;
        let parent = TestDirectory::new();
        let temp = TempFiles::new(&parent.0, PLUGIN).unwrap();
        let workspace = workspace::prepare(&parent.0, PLUGIN, "build").unwrap();
        let mode = |path: &Path| fs::metadata(path).unwrap().permissions().mode() & 0o777;
        for directory in [
            &temp.root,
            temp.root.parent().unwrap(),
            &parent.0.join("handoff"),
            &workspace,
            workspace.parent().unwrap(),
        ] {
            assert_eq!(mode(directory), 0o700);
        }
        let file = temp.write("input", Extension::Xyz, "example").unwrap();
        assert_eq!(mode(&file), 0o600);
        let file = workspace.join("input.xyz");
        create_file(&file).unwrap();
        assert_eq!(mode(&file), 0o600);
    }

    #[cfg(windows)]
    #[test]
    fn permissive_parent_cannot_grant_access_to_handoff_files_or_workspace_roots() {
        use std::process::Command;
        let parent = TestDirectory::new();
        // Everyone gets inheritable Full Control, independently of the runner's temp policy.
        let status = Command::new("icacls")
            .arg(&parent.0)
            .args(["/grant", "*S-1-1-0:(OI)(CI)F"])
            .status()
            .unwrap();
        assert!(status.success());
        let check_denied = |error: io::Error| {
            assert_eq!(error.kind(), io::ErrorKind::PermissionDenied);
            assert!(error.to_string().contains("current-user-only DACL"));
        };
        for name in [ROOT_NAME, workspace::ROOT_NAME] {
            let inherited = parent.0.join(name);
            fs::create_dir(&inherited).unwrap();
            let error = if name == ROOT_NAME {
                TempFiles::new(&parent.0, PLUGIN).err().unwrap()
            } else {
                workspace::prepare(&parent.0, PLUGIN, "build").unwrap_err()
            };
            check_denied(error);
            fs::remove_dir(inherited).unwrap();
        }
        // Preserve user output under the old, inherited roots during creation and cleanup.
        let legacy = ["handoff", "companion-workspaces"].map(|name| parent.0.join(name));
        for root in &legacy {
            fs::create_dir(root).unwrap();
            check_denied(safe_dir(root).unwrap_err());
            fs::write(root.join("user-output"), b"legacy").unwrap();
        }
        let temp = TempFiles::new(&parent.0, PLUGIN).unwrap();
        let workspace = workspace::prepare(&parent.0, PLUGIN, "build").unwrap();
        for directory in [
            &temp.root,
            temp.root.parent().unwrap(),
            &parent.0.join(ROOT_NAME),
            &workspace,
            workspace.parent().unwrap(),
        ] {
            safe_dir(directory).unwrap();
        }
        for dir in [&temp.root, &workspace] {
            let path = dir.join("input.xyz");
            drop(create_file(&path).unwrap());
            crate::app_handoff::consent::require_private_file_acl(&open_plain_file(&path).unwrap())
                .unwrap();
        }
        clean(&parent.0, SystemTime::now() + Duration::from_secs(86401));
        for root in &legacy {
            assert_eq!(fs::read(root.join("user-output")).unwrap(), b"legacy");
            check_denied(safe_dir(root).unwrap_err());
        }
    }
}
