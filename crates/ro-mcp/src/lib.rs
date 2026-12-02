//! Capability-scoped, workspace-jailed MCP server (`CON-02`) with staged `CON-01` mutations.
//!
//! Production builds compile `Clock`/`SystemClock` only; synthetic `now`/clock fields are
//! rejected with `test_clock_unavailable_in_release_build`.

pub mod error;
pub mod jail;
pub mod registry;
pub mod server;
pub mod staging;

pub use error::McpError;
pub use registry::{static_capability_manifest as capability_manifest, AllowlistedTool};
pub use server::{McpServer, MCP_PROTOCOL_VERSION};
pub use suite_contracts::mcp::{
    McpCapabilityManifest, McpErrorCode, McpToolCapability, McpToolDescriptor, StagedChangeEntry,
    StagedMutationEnvelope,
};
