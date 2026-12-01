use std::sync::OnceLock;

use regex::Regex;

fn bearer_pattern() -> &'static Regex {
    static PATTERN: OnceLock<Regex> = OnceLock::new();
    PATTERN.get_or_init(|| {
        Regex::new(r"(?i)bearer\s+[A-Za-z0-9._~+/=-]{6,}").expect("合法的 Bearer 正则")
    })
}

fn key_value_pattern() -> &'static Regex {
    static PATTERN: OnceLock<Regex> = OnceLock::new();
    PATTERN.get_or_init(|| {
        Regex::new(
            r#"(?i)\b(token|password|passwd|secret|authorization|access[_-]?key)\b(\s*[:=]\s*)([^\s"',;]{2,})"#,
        )
        .expect("合法的敏感键值正则")
    })
}

fn basic_authorization_pattern() -> &'static Regex {
    static PATTERN: OnceLock<Regex> = OnceLock::new();
    PATTERN.get_or_init(|| {
        Regex::new(r"(?i)\bauthorization\s*:\s*basic\s+[A-Za-z0-9+/=]{4,}")
            .expect("合法的 Basic 认证正则")
    })
}

fn prefixed_token_pattern() -> &'static Regex {
    static PATTERN: OnceLock<Regex> = OnceLock::new();
    PATTERN.get_or_init(|| {
        Regex::new(r"\b(?:(?:gh[pousr]|gitee)_[A-Za-z0-9]{16,}|sk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{20,})\b")
            .expect("合法的 Token 前缀正则")
    })
}

/// 日志与错误 DTO 的统一脱敏入口。
/// 只处理凭据形态，不改写普通文本。
pub fn redact(input: &str) -> String {
    // 先处理 Bearer/Basic，否则键值规则会把 "Bearer"/"Basic" 误当成凭据值，
    // 导致后面的真实 Token 被留下。
    let step = bearer_pattern().replace_all(input, "Bearer ***");
    let step = basic_authorization_pattern().replace_all(&step, "Authorization: Basic ***");
    let step = key_value_pattern().replace_all(&step, "$1$2***");
    prefixed_token_pattern()
        .replace_all(&step, "***")
        .to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn redacts_token_and_password_values() {
        let output = redact("token=super-secret password: hunter2 normal text");
        assert!(!output.contains("super-secret"));
        assert!(!output.contains("hunter2"));
        assert!(output.contains("normal text"));
    }

    #[test]
    fn redacts_bearer_header() {
        let output = redact("Authorization: Bearer abcdef.123456");
        assert!(!output.contains("abcdef.123456"));
        assert!(output.contains("***"));
    }

    #[test]
    fn redacts_basic_authorization_header() {
        let output = redact("Authorization: Basic dXNlcjpzZWNyZXQtdG9rZW4=");
        assert!(!output.contains("dXNlcjpzZWNyZXQtdG9rZW4="));
        assert!(output.contains("***"));
    }

    #[test]
    fn redacts_prefixed_tokens() {
        let output = redact("ghp_abcdefghijklmnopqrstuvwxyz012345");
        assert!(!output.contains("ghp_"));
    }

    #[test]
    fn keeps_ordinary_words() {
        let input = "tokenizer 与 passwordless 是普通词";
        assert_eq!(redact(input), input);
    }
}
