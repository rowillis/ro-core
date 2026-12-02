//! Manifest-owned agent surface manager and crate-local templates (`CON-06`, `CMP-05`).

pub mod error;
pub mod manager;
pub mod manifest;
pub mod templates;

pub use error::{SurfaceError, SurfaceErrorCode};
pub use manager::{CheckReport, DriftEntry, SurfaceManager, SyncReport};
pub use manifest::{
    SurfaceManifest, SurfaceManifestEntry, GENERATOR_VERSION, MANIFEST_REL_PATH,
    MANIFEST_SCHEMA_VERSION,
};
pub use templates::{SurfaceTarget, SurfaceTemplate, MANAGED_SURFACE_ROOTS};
