use std::fmt;

use serde::Serialize;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CommandError {
    pub code: &'static str,
    pub message: String,
}

impl CommandError {
    pub fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }

    pub fn internal_state() -> Self {
        Self::new(
            "internal-state",
            "The desktop persistence state is unavailable. Restart ImageVC and try again.",
        )
    }

    pub fn io(operation: &'static str) -> Self {
        Self::new(
            "filesystem-error",
            format!("The desktop filesystem could not complete {operation}. No editor state was changed."),
        )
    }

    pub fn join() -> Self {
        Self::new(
            "native-operation-failed",
            "The native persistence operation did not complete. No editor state was changed.",
        )
    }
}

impl fmt::Display for CommandError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.message)
    }
}

impl std::error::Error for CommandError {}

pub type CommandResult<T> = Result<T, CommandError>;
