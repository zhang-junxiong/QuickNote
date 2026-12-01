use std::process::Command;

use crate::domain::error::AppError;

/// Gitee HTTPS 认证信息。Token 只存在于内存和子进程环境变量中，
/// 不写入日志、命令行参数、配置文件或仓库文件。
#[derive(Clone)]
pub struct GitAuth {
    pub username: String,
    pub token: String,
}

impl std::fmt::Debug for GitAuth {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("GitAuth")
            .field("username", &self.username)
            .field("token", &"<redacted>")
            .finish()
    }
}

impl GitAuth {
    pub fn new(username: impl Into<String>, token: impl Into<String>) -> Result<Self, AppError> {
        let auth = Self {
            username: username.into().trim().to_string(),
            token: token.into().trim().to_string(),
        };
        auth.validate()?;
        Ok(auth)
    }

    fn validate(&self) -> Result<(), AppError> {
        if self.username.is_empty() {
            return Err(AppError::invalid_argument("Gitee 用户名不能为空"));
        }
        if self.username.len() > 256
            || self.username.contains(':')
            || self.username.chars().any(char::is_control)
        {
            return Err(AppError::invalid_argument("Gitee 用户名无效"));
        }
        if self.token.is_empty() {
            return Err(AppError::invalid_argument("Gitee Token 不能为空"));
        }
        if self.token.len() > 4096 || self.token.chars().any(char::is_control) {
            return Err(AppError::invalid_argument("Gitee Token 无效"));
        }
        Ok(())
    }

    /// Basic 认证头。用于通过 `http.extraHeader` 注入，避免出现在 argv 中。
    pub fn authorization_header(&self) -> String {
        let raw = format!("{}:{}", self.username, self.token);
        format!("Authorization: Basic {}", base64_encode(raw.as_bytes()))
    }

    pub fn apply(&self, command: &mut Command, url: &url::Url) {
        // Git 通过 GIT_CONFIG_* 环境变量读取临时配置；不会写入任何文件。
        command
            .env("GIT_CONFIG_COUNT", "1")
            .env("GIT_CONFIG_KEY_0", format!("http.{url}.extraHeader"))
            .env("GIT_CONFIG_VALUE_0", self.authorization_header());
    }
}

fn base64_encode(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut output = String::with_capacity(input.len().div_ceil(3) * 4);
    for chunk in input.chunks(3) {
        let first = chunk[0];
        let second = chunk.get(1).copied().unwrap_or(0);
        let third = chunk.get(2).copied().unwrap_or(0);
        output.push(TABLE[(first >> 2) as usize] as char);
        output.push(TABLE[(((first & 0b11) << 4) | (second >> 4)) as usize] as char);
        if chunk.len() > 1 {
            output.push(TABLE[(((second & 0b1111) << 2) | (third >> 6)) as usize] as char);
        } else {
            output.push('=');
        }
        if chunk.len() > 2 {
            output.push(TABLE[(third & 0b111111) as usize] as char);
        } else {
            output.push('=');
        }
    }
    output
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encodes_basic_auth_without_leaking_token_in_debug() {
        let auth = GitAuth::new("user", "secret-token").expect("认证信息");
        assert_eq!(
            auth.authorization_header(),
            "Authorization: Basic dXNlcjpzZWNyZXQtdG9rZW4="
        );
        assert!(!format!("{auth:?}").contains("secret-token"));
    }

    #[test]
    fn base64_matches_rfc4648_vectors() {
        assert_eq!(base64_encode(b""), "");
        assert_eq!(base64_encode(b"f"), "Zg==");
        assert_eq!(base64_encode(b"fo"), "Zm8=");
        assert_eq!(base64_encode(b"foo"), "Zm9v");
        assert_eq!(base64_encode(b"foobar"), "Zm9vYmFy");
    }

    #[test]
    fn rejects_empty_credentials() {
        assert!(GitAuth::new("", "token").is_err());
        assert!(GitAuth::new("user", "").is_err());
        assert!(GitAuth::new("user", "line\nbreak").is_err());
    }
}
