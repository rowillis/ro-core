//! `CON-03` isolated `tempfile` scratch directories (`0700`) and files (`0600`).

use std::fs;
use std::io::Write;
use std::path::{Component, Path, PathBuf};

use tempfile::TempDir;

use crate::error::ExecError;

/// An isolated scratch workspace backed by `tempfile::TempDir` with `0700` permissions on POSIX.
#[derive(Debug)]
pub struct ScratchDir {
    dir: TempDir,
}

impl ScratchDir {
    /// Creates a new isolated scratch directory with `0700` permissions on POSIX.
    pub fn new(prefix: &str) -> Result<Self, ExecError> {
        validate_simple_name(prefix, "scratch prefix")?;
        let dir = tempfile::Builder::new().prefix(prefix).tempdir()?;
        set_dir_permissions_0700(dir.path())?;
        Ok(Self { dir })
    }

    /// Returns the path of the scratch root directory.
    pub fn path(&self) -> &Path {
        self.dir.path()
    }

    /// Creates a named subdirectory inside the scratch root with `0700` permissions on POSIX.
    pub fn create_subdir(&self, name: &str) -> Result<PathBuf, ExecError> {
        validate_simple_name(name, "subdir name")?;
        let path = self.dir.path().join(name);
        fs::create_dir(&path)?;
        set_dir_permissions_0700(&path)?;
        Ok(path)
    }

    /// Creates a file inside the scratch root with `0600` permissions on POSIX,
    /// writes `contents`, syncs it to disk, and returns its path (cleaned up when `ScratchDir` drops).
    pub fn create_secret_file(&self, prefix: &str, contents: &[u8]) -> Result<PathBuf, ExecError> {
        validate_simple_name(prefix, "secret file prefix")?;
        let mut named = tempfile::Builder::new()
            .prefix(prefix)
            .tempfile_in(self.dir.path())?;
        set_file_permissions_0600(named.path())?;
        named.write_all(contents)?;
        named.as_file().sync_all()?;
        let (_file, path) = named
            .keep()
            .map_err(|err| ExecError::Io(err.error))?;
        set_file_permissions_0600(&path)?;
        Ok(path)
    }
}

fn validate_simple_name(name: &str, label: &str) -> Result<(), ExecError> {
    if name.is_empty()
        || name.contains('\0')
        || name.contains('/')
        || name.contains('\\')
        || name == "."
        || name == ".."
    {
        return Err(ExecError::invalid_command(format!(
            "invalid {label}: {name:?}"
        )));
    }
    let mut components = Path::new(name).components();
    match (components.next(), components.next()) {
        (Some(Component::Normal(_)), None) => Ok(()),
        _ => Err(ExecError::invalid_command(format!(
            "invalid {label}: {name:?}"
        ))),
    }
}

#[cfg(unix)]
fn set_dir_permissions_0700(path: &Path) -> Result<(), ExecError> {
    use std::os::unix::fs::PermissionsExt;
    fs::set_permissions(path, fs::Permissions::from_mode(0o700))?;
    Ok(())
}

#[cfg(not(unix))]
fn set_dir_permissions_0700(_path: &Path) -> Result<(), ExecError> {
    Ok(())
}

#[cfg(unix)]
fn set_file_permissions_0600(path: &Path) -> Result<(), ExecError> {
    use std::os::unix::fs::PermissionsExt;
    fs::set_permissions(path, fs::Permissions::from_mode(0o600))?;
    Ok(())
}

#[cfg(not(unix))]
fn set_file_permissions_0600(_path: &Path) -> Result<(), ExecError> {
    Ok(())
}
