//! One cache of what a program file answers when asked once: Codex's model catalog
//! (`codex debug models --bundled`) and its feature list (`codex features list`).
//!
//! An answer lives until the program file's size or modification time changes. Statuses and runs
//! asking at the same time share one process. A read that failed is tried again by a caller that
//! asks for a refresh (an explicit status refresh, or a run, which always does) or when the file
//! changes. While the managed copy is installed, updated or removed, no read of it starts.
//!
//! Lock order: the entries lock is held while a read starts, so starting takes the Codex auth lock
//! and then the process list after it; nothing here takes the entries lock while holding either.
use super::{
    probe::{CatalogFailure, ProbePlatform},
    run::{KillReason, ToolRun},
};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{Arc, Condvar, Mutex},
    thread,
    time::{Duration, Instant, SystemTime},
};

/// The identity of a program file as far as its answers are concerned.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct ProgramFile {
    size: u64,
    modified: SystemTime,
}

impl ProgramFile {
    pub(super) fn of(program: &Path) -> Option<Self> {
        let metadata = std::fs::metadata(program).ok()?;
        Some(Self {
            size: metadata.len(),
            modified: metadata.modified().ok()?,
        })
    }
}

enum ReadState<T> {
    Running(Arc<ToolRun>),
    /// The program answered. Kept until the program file changes.
    Ready(T),
    /// No answer: no start, a timeout, a crash, too much output, an unreadable answer.
    Failed,
}

struct ReadEntry<T> {
    /// Tells this read from a later one of the same program.
    number: u64,
    file: ProgramFile,
    managed: bool,
    state: ReadState<T>,
}

struct ReadEntries<T> {
    begun: u64,
    /// Installs, updates and removals of the managed copy under way: no read of it starts.
    blocked: usize,
    programs: HashMap<PathBuf, ReadEntry<T>>,
}

impl<T> Default for ReadEntries<T> {
    fn default() -> Self {
        Self {
            begun: 0,
            blocked: 0,
            programs: HashMap::new(),
        }
    }
}

struct CacheInner<T> {
    entries: Mutex<ReadEntries<T>>,
    changed: Condvar,
}

/// What a caller learns: the answer, or none with `pending` while a read is still under way (or
/// cannot start yet), and the program file the answer belongs to.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct ReadAnswer<T> {
    pub value: Option<T>,
    pub pending: bool,
    pub file: Option<ProgramFile>,
}

impl<T> ReadAnswer<T> {
    fn new(value: Option<T>, pending: bool, file: Option<ProgramFile>) -> Self {
        Self {
            value,
            pending,
            file,
        }
    }
}

pub(super) struct ProgramCache<T> {
    inner: Arc<CacheInner<T>>,
}

impl<T> Clone for ProgramCache<T> {
    fn clone(&self) -> Self {
        Self {
            inner: self.inner.clone(),
        }
    }
}

impl<T> Default for ProgramCache<T> {
    fn default() -> Self {
        Self {
            inner: Arc::new(CacheInner {
                entries: Mutex::new(ReadEntries::default()),
                changed: Condvar::new(),
            }),
        }
    }
}

/// Keeps reads of the managed copy from starting until it is dropped, also when the install or
/// removal that holds it fails.
#[must_use]
pub(super) struct ReadBlock(Vec<Box<dyn FnOnce() + Send>>);

impl ReadBlock {
    pub(super) fn join(mut self, mut other: ReadBlock) -> Self {
        self.0.append(&mut other.0);
        self
    }
}

impl Drop for ReadBlock {
    fn drop(&mut self) {
        for release in self.0.drain(..) {
            release();
        }
    }
}

impl<T: Clone + Send + 'static> ProgramCache<T> {
    /// How many programs have an entry.
    #[cfg(test)]
    pub(super) fn len(&self) -> usize {
        self.inner.entries.lock().unwrap().programs.len()
    }

    /// The answer of `program`: a read starts when the file is new or changed, or with `refresh`
    /// after a failure, and is waited for at most `wait`. `start` runs under the entries lock, so
    /// [`Self::block_managed`] sees every read that has begun.
    pub(super) fn read(
        &self,
        program: &Path,
        managed: bool,
        refresh: bool,
        wait: Duration,
        start: impl FnOnce() -> Result<Arc<ToolRun>, CatalogFailure>,
        finish: fn(&ToolRun) -> Result<T, CatalogFailure>,
    ) -> ReadAnswer<T> {
        let Some(file) = ProgramFile::of(program) else {
            return ReadAnswer::new(None, false, None);
        };
        let mut entries = self.inner.entries.lock().unwrap();
        let begin = match entries.programs.get(program) {
            Some(entry) if entry.file == file => match &entry.state {
                ReadState::Ready(value) => {
                    return ReadAnswer::new(Some(value.clone()), false, Some(file))
                }
                ReadState::Failed => refresh,
                ReadState::Running(_) => false,
            },
            _ => true,
        };
        if begin {
            if managed && entries.blocked > 0 {
                // Being installed, updated or removed: the next status or run reads it.
                return ReadAnswer::new(None, true, Some(file));
            }
            entries.begun += 1;
            let number = entries.begun;
            let state = match start() {
                Ok(run) => {
                    let inner = self.inner.clone();
                    let (program, probe) = (program.to_owned(), run.clone());
                    thread::spawn(move || {
                        let outcome = finish(&probe);
                        drop(probe);
                        let mut entries = inner.entries.lock().unwrap();
                        if let Some(entry) = entries
                            .programs
                            .get_mut(&program)
                            .filter(|entry| entry.number == number)
                        {
                            entry.state = match outcome {
                                Ok(value) => ReadState::Ready(value),
                                Err(_) => ReadState::Failed,
                            };
                        }
                        drop(entries);
                        inner.changed.notify_all();
                    });
                    ReadState::Running(run)
                }
                Err(_) => ReadState::Failed,
            };
            entries.programs.insert(
                program.to_owned(),
                ReadEntry {
                    number,
                    file: file.clone(),
                    managed,
                    state,
                },
            );
        }

        let deadline = Instant::now() + wait;
        loop {
            let Some(entry) = entries.programs.get(program).filter(|e| e.file == file) else {
                // Stopped for an install or removal, or the file changed: the next caller reads it.
                return ReadAnswer::new(None, true, Some(file));
            };
            match &entry.state {
                ReadState::Ready(value) => {
                    return ReadAnswer::new(Some(value.clone()), false, Some(file))
                }
                ReadState::Failed => return ReadAnswer::new(None, false, Some(file)),
                ReadState::Running(_) => {
                    let Some(remaining) = deadline.checked_duration_since(Instant::now()) else {
                        return ReadAnswer::new(None, true, Some(file));
                    };
                    entries = self
                        .inner
                        .changed
                        .wait_timeout(entries, remaining)
                        .unwrap()
                        .0;
                }
            }
        }
    }

    /// Stops new reads of the managed copy from starting, and takes out those running, which the
    /// caller ends with [`block_and_stop`]. Reads may start again once the block is dropped.
    pub(super) fn block_managed(&self) -> (ReadBlock, Vec<Arc<ToolRun>>) {
        let mut entries = self.inner.entries.lock().unwrap();
        entries.blocked += 1;
        let inner = self.inner.clone();
        let block = ReadBlock(vec![Box::new(move || {
            inner.entries.lock().unwrap().blocked -= 1;
        })]);
        let mut runs = Vec::new();
        entries.programs.retain(|_, entry| match &entry.state {
            ReadState::Running(run) if entry.managed => {
                runs.push(run.clone());
                false
            }
            _ => true,
        });
        drop(entries);
        self.inner.changed.notify_all();
        (block, runs)
    }
}

/// Blocks reads of the managed copy in every given cache, then ends each read of it still running
/// and waits for it, so that Windows can replace or delete the file. The block is released when the
/// returned value is dropped, and at once when a read does not stop.
pub(super) fn block_and_stop(
    blocks: impl IntoIterator<Item = (ReadBlock, Vec<Arc<ToolRun>>)>,
) -> Result<ReadBlock, String> {
    let mut block = ReadBlock(Vec::new());
    let mut runs = Vec::new();
    for (next, running) in blocks {
        block = block.join(next);
        runs.extend(running);
    }
    stop_reads(runs)?;
    Ok(block)
}

fn stop_reads(runs: Vec<Arc<ToolRun>>) -> Result<(), String> {
    for run in &runs {
        // It has nothing to save.
        run.kill_now(KillReason::Cancelled);
    }
    for run in runs {
        if !run.wait_finished(super::run::supervision_limit(Duration::from_secs(5))) {
            return Err("Codex did not stop reading its model or feature list; try again.".into());
        }
    }
    Ok(())
}

/// Whether a finished read ended by a signal or a crash rather than a normal exit. A crash on
/// Windows is an exit code that is an NTSTATUS error (0xC0000000 and up, negative as an `i32`).
pub(super) fn crashed(code: Option<i32>, signal: Option<i32>, platform: ProbePlatform) -> bool {
    signal.is_some()
        || match code {
            None => true,
            Some(code) => platform == ProbePlatform::Windows && (code as u32) >= 0xC000_0000,
        }
}
