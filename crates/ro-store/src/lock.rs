//! Platform-agnostic OS kernel FD lock abstraction (`flock` on Unix, `LockFileEx` on Windows).
//!
//! Never creates `.pid` lockfiles: mutual exclusion is enforced solely by the OS kernel on an
//! open file descriptor, so abrupt process termination releases the lock immediately.

use std::fs::{self, File, OpenOptions};
use std::io;
use std::path::{Path, PathBuf};
use std::thread;
use std::time::{Duration, Instant};

use crate::error::StoreError;

/// Default contention timeout (`5s`, per `CON-05`).
pub const DEFAULT_LOCK_TIMEOUT: Duration = Duration::from_secs(5);
/// Default retry poll interval while waiting for a contended OS lock.
pub const DEFAULT_POLL_INTERVAL: Duration = Duration::from_millis(10);

/// Exclusive or shared OS kernel FD lock mode.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LockMode {
    Exclusive,
    Shared,
}

/// Configuration for acquiring an OS kernel FD lock.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct LockOptions {
    pub mode: LockMode,
    pub timeout: Duration,
    pub poll_interval: Duration,
}

impl LockOptions {
    pub const fn exclusive(timeout: Duration) -> Self {
        Self {
            mode: LockMode::Exclusive,
            timeout,
            poll_interval: DEFAULT_POLL_INTERVAL,
        }
    }

    pub const fn shared(timeout: Duration) -> Self {
        Self {
            mode: LockMode::Shared,
            timeout,
            poll_interval: DEFAULT_POLL_INTERVAL,
        }
    }
}

/// RAII guard holding an active OS kernel file-descriptor lock.
///
/// Dropping the guard unlocks the file descriptor and closes the handle. If the owning process
/// terminates abruptly, the operating system kernel releases the lock automatically.
#[derive(Debug)]
pub struct LockGuard {
    file: File,
    path: PathBuf,
}

impl LockGuard {
    pub fn path(&self) -> &Path {
        &self.path
    }
}

impl Drop for LockGuard {
    fn drop(&mut self) {
        let _ = unlock_file(&self.file);
    }
}

/// Platform-agnostic entry point for acquiring OS kernel FD locks.
pub struct OsLockHandle;

impl OsLockHandle {
    pub fn acquire(path: impl AsRef<Path>, options: LockOptions) -> Result<LockGuard, StoreError> {
        let path = path.as_ref().to_path_buf();
        if let Some(parent) = path.parent() {
            if !parent.as_os_str().is_empty() {
                fs::create_dir_all(parent)?;
            }
        }

        let file = OpenOptions::new()
            .create(true)
            .read(true)
            .write(true)
            .truncate(false)
            .open(&path)?;

        let deadline = Instant::now().checked_add(options.timeout);
        let poll = if options.poll_interval.is_zero() {
            DEFAULT_POLL_INTERVAL
        } else {
            options.poll_interval
        };

        loop {
            if try_lock_file(&file, options.mode)? {
                return Ok(LockGuard { file, path });
            }

            let now = Instant::now();
            if let Some(deadline) = deadline {
                if now >= deadline {
                    return Err(StoreError::LockContentionTimeout {
                        path: path.display().to_string(),
                        timeout_ms: u64::try_from(options.timeout.as_millis()).unwrap_or(u64::MAX),
                    });
                }

                let remaining = deadline.saturating_duration_since(now);
                thread::sleep(remaining.min(poll));
            } else {
                thread::sleep(poll);
            }
        }
    }

    pub fn acquire_exclusive(
        path: impl AsRef<Path>,
        timeout: Duration,
    ) -> Result<LockGuard, StoreError> {
        Self::acquire(path, LockOptions::exclusive(timeout))
    }

    pub fn acquire_shared(
        path: impl AsRef<Path>,
        timeout: Duration,
    ) -> Result<LockGuard, StoreError> {
        Self::acquire(path, LockOptions::shared(timeout))
    }
}

#[cfg(unix)]
fn try_lock_file(file: &File, mode: LockMode) -> io::Result<bool> {
    use std::os::unix::io::AsRawFd;

    let op = match mode {
        LockMode::Exclusive => libc::LOCK_EX | libc::LOCK_NB,
        LockMode::Shared => libc::LOCK_SH | libc::LOCK_NB,
    };

    loop {
        // SAFETY: `file.as_raw_fd()` is a valid open descriptor owned by `file`.
        let rc = unsafe { libc::flock(file.as_raw_fd(), op) };
        if rc == 0 {
            return Ok(true);
        }
        let err = io::Error::last_os_error();
        match err.raw_os_error() {
            Some(code) if code == libc::EINTR => continue,
            Some(code) if code == libc::EWOULDBLOCK || code == libc::EAGAIN => return Ok(false),
            _ => return Err(err),
        }
    }
}

#[cfg(unix)]
fn unlock_file(file: &File) -> io::Result<()> {
    use std::os::unix::io::AsRawFd;

    loop {
        // SAFETY: `file.as_raw_fd()` is a valid open descriptor owned by `file`.
        let rc = unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_UN) };
        if rc == 0 {
            return Ok(());
        }
        let err = io::Error::last_os_error();
        if err.raw_os_error() == Some(libc::EINTR) {
            continue;
        }
        return Err(err);
    }
}

#[cfg(windows)]
fn try_lock_file(file: &File, mode: LockMode) -> io::Result<bool> {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Foundation::{ERROR_LOCK_VIOLATION, HANDLE};
    use windows_sys::Win32::Storage::FileSystem::{
        LockFileEx, LOCKFILE_EXCLUSIVE_LOCK, LOCKFILE_FAIL_IMMEDIATELY,
    };
    use windows_sys::Win32::System::IO::OVERLAPPED;

    let mut flags = LOCKFILE_FAIL_IMMEDIATELY;
    if mode == LockMode::Exclusive {
        flags |= LOCKFILE_EXCLUSIVE_LOCK;
    }

    // SAFETY: zeroed OVERLAPPED specifies byte offset 0.
    let mut overlapped: OVERLAPPED = unsafe { std::mem::zeroed() };
    let handle = file.as_raw_handle() as HANDLE;

    // SAFETY: `handle` is valid for the lifetime of `file`, and `overlapped` is valid for this call.
    let ok = unsafe { LockFileEx(handle, flags, 0, u32::MAX, u32::MAX, &mut overlapped) };
    if ok != 0 {
        return Ok(true);
    }

    let err = io::Error::last_os_error();
    if err.raw_os_error() == Some(ERROR_LOCK_VIOLATION as i32) {
        return Ok(false);
    }
    Err(err)
}

#[cfg(windows)]
fn unlock_file(file: &File) -> io::Result<()> {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Foundation::HANDLE;
    use windows_sys::Win32::Storage::FileSystem::UnlockFileEx;
    use windows_sys::Win32::System::IO::OVERLAPPED;

    // SAFETY: zeroed OVERLAPPED specifies byte offset 0.
    let mut overlapped: OVERLAPPED = unsafe { std::mem::zeroed() };
    let handle = file.as_raw_handle() as HANDLE;

    // SAFETY: `handle` is valid for the lifetime of `file`, and `overlapped` is valid for this call.
    let ok = unsafe { UnlockFileEx(handle, 0, u32::MAX, u32::MAX, &mut overlapped) };
    if ok != 0 {
        return Ok(());
    }
    Err(io::Error::last_os_error())
}
