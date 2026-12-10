//! NSIS 安装钩子（文件关联注册）的静态约束。
//!
//! F05 要求：安装与升级只注册 QuickNote 自有的处理能力，
//! 不改写任何扩展名的回退默认值，不写 UserChoice，卸载只清理自有注册。
//! 这些约束体现在 `src-tauri/installer-hooks.nsh` 与 `tauri.conf.json` 里，
//! 这里用单元测试把它们钉死，避免后续改动悄悄退化。

/// QuickNote 自有的文件关联 ProgID。
pub const FILE_ASSOCIATION_PROG_ID: &str = "QuickNote.Markdown.1";

/// QuickNote 声明支持的文件扩展名。
pub const FILE_ASSOCIATION_EXTENSIONS: [&str; 2] = [".md", ".markdown"];

/// NSIS 钩子脚本原文。
pub const HOOKS: &str = include_str!("../../installer-hooks.nsh");

/// 打包配置原文。
pub const BUNDLE_CONFIG: &str = include_str!("../../tauri.conf.json");

/// 取出某个 `!macro <name> ... !macroend` 的宏体文本。
pub fn macro_body(script: &str, name: &str) -> Option<String> {
    let start_marker = format!("!macro {name}");
    let start = script.find(&start_marker)?;
    let body_start = start + start_marker.len();
    let end = script[body_start..].find("!macroend")? + body_start;
    Some(script[body_start..end].to_string())
}

/// 展开脚本里的 `!define NAME "value"`，便于断言最终写入的注册表路径。
pub fn expand_defines(script: &str) -> String {
    let mut output = script.to_string();
    for name in [
        "QN_PROGID",
        "QN_CLASSES",
        "QN_EXE",
        "QN_APP_CAPABILITIES",
        "QN_NEW_EXTENSION",
        "QN_NEW_PROGID",
    ] {
        let marker = format!("!define {name} ");
        let Some(start) = output.find(&marker) else {
            continue;
        };
        let rest = &output[start + marker.len()..];
        let Some(quote) = rest.find('"') else {
            continue;
        };
        let after = &rest[quote + 1..];
        let Some(end) = after.find('"') else { continue };
        let value = &after[..end];
        output = output.replace(&format!("${{{name}}}"), value);
    }
    output.replace("${MAINBINARYNAME}", "quicknote")
}

/// 去掉 NSIS 注释，只保留可执行语句，避免注释文字影响断言。
pub fn code_only(script: &str) -> String {
    let mut output = String::new();
    for line in script.lines() {
        if line.trim_start().starts_with(';') {
            continue;
        }
        let mut in_quotes = false;
        let mut cut = line.len();
        for (index, ch) in line.char_indices() {
            if ch == '"' {
                in_quotes = !in_quotes;
            } else if ch == ';' && !in_quotes {
                cut = index;
                break;
            }
        }
        output.push_str(&line[..cut]);
        output.push('\n');
    }
    output
}

/// 注册宏体（安装时执行的部分），已展开脚本变量。
pub fn register_body() -> Option<String> {
    macro_body(&expand_defines(HOOKS), "QN_RegisterFileHandling")
}

/// 清理宏体（卸载时执行的部分），已展开脚本变量。
pub fn unregister_body() -> Option<String> {
    macro_body(&expand_defines(HOOKS), "QN_UnregisterFileHandling")
}

#[cfg(test)]
mod tests {
    use super::*;

    const INNO: &str = include_str!("../../installer/QuickNote.iss");

    #[test]
    fn explorer_new_creates_an_empty_md_file_and_uninstalls_its_private_type() {
        let template = r"Software\Classes\.quicknote-new-markdown";
        let prog_id = "QuickNote.NewMarkdownDocument";
        let install = register_body().unwrap();
        let uninstall = unregister_body().unwrap();
        let inno = INNO.replace(r"{app}\{#MyAppExeName}", r"$INSTDIR\quicknote.exe");
        let exe = r"$INSTDIR\quicknote.exe";
        let shell_new = format!(r"{template}\ShellNew");
        let config = format!(r"{shell_new}\Config");

        for (key, name, value) in [
            (template, "", prog_id.to_string()),
            (&shell_new, "NullFile", String::new()),
            (&shell_new, "MenuText", format!("@{exe},-4101")),
            (&shell_new, "ItemName", format!("@{exe},-4102")),
            (&config, "NoExtension", String::new()),
        ] {
            assert!(install.contains(&format!(r#"WriteRegStr HKCU "{key}" "{name}" "{value}""#)));
            let value_name = if name.is_empty() {
                String::new()
            } else {
                format!(r#"ValueName: "{name}"; "#)
            };
            assert!(inno.contains(&format!(
                r#"Root: HKCU; Subkey: "{key}"; ValueType: string; {value_name}ValueData: "{value}""#
            )));
        }
        let resources = include_str!("../../installer/shell-new.rc");
        let names: Vec<_> = resources
            .lines()
            .filter_map(|line| line.trim().strip_prefix("4102 "))
            .collect();
        assert!(!names.is_empty() && names.iter().all(|name| name.ends_with(".md\"")));

        for key in [template, &format!(r"Software\Classes\{prog_id}")] {
            assert!(uninstall.contains(&format!(r#"DeleteRegKey HKCU "{key}""#)));
            assert!(inno.lines().any(|line| {
                line.contains(&format!(r#"Root: HKCU; Subkey: "{key}";"#))
                    && line.contains("Flags: uninsdeletekey")
            }));
        }
        for extension in FILE_ASSOCIATION_EXTENSIONS {
            let key = format!(r"Software\Classes\{extension}");
            for script in [&install, &uninstall, &inno] {
                assert!(!script.contains(&format!(r#""{key}""#)));
                assert!(!script.contains(&format!(r#""{key}\ShellNew"#)));
            }
        }
        assert!(!inno.to_lowercase().contains("userchoice"));
    }

    /// F05：不得再使用 Tauri 的 fileAssociations。
    /// 它会用 APP_ASSOCIATE 改写 `Software\Classes\.md` 的默认值并共用通用类名。
    #[test]
    fn bundle_config_does_not_use_tauri_file_associations() {
        assert!(
            !BUNDLE_CONFIG.contains("fileAssociations"),
            "必须移除 bundle.fileAssociations，改用 NSIS 钩子注册自有处理能力"
        );
        assert!(
            BUNDLE_CONFIG.contains("installer-hooks.nsh"),
            "必须通过 NSIS installerHooks 注册文件关联"
        );
    }

    /// F05：注册阶段不得写扩展名的默认值，也不得触碰 UserChoice。
    #[test]
    fn registration_never_rewrites_fallback_or_user_choice() {
        let body = code_only(&register_body().expect("注册宏"));
        for extension in FILE_ASSOCIATION_EXTENSIONS {
            let pattern = format!("Software\\Classes\\{extension}\" \"\"");
            assert!(
                !body.contains(&pattern),
                "不得写入扩展名 {extension} 的默认值：{pattern}"
            );
            // 也不得出现“写扩展名键但不带子键”的形式。
            let bare = format!("Software\\Classes\\{extension}\"");
            assert!(
                !body.contains(&bare),
                "不得直接写入扩展名 {extension} 的注册表键"
            );
        }
        assert!(
            !body.to_lowercase().contains("userchoice"),
            "安装脚本不得写入 UserChoice"
        );
        assert!(
            !body.to_lowercase().contains("fileexts"),
            "安装脚本不得写入 FileExts 下的用户选择"
        );
    }

    /// F05：注册内容必须覆盖自有 ProgID 与两个扩展名。
    #[test]
    fn registration_declares_own_prog_id_and_both_extensions() {
        let body = register_body().expect("注册宏");
        assert!(body.contains(FILE_ASSOCIATION_PROG_ID));
        assert!(body.contains("Software\\Classes\\.md\\OpenWithProgids"));
        assert!(body.contains("Software\\Classes\\.markdown\\OpenWithProgids"));
        assert!(body.contains("RegisteredApplications"));
        // 处理命令必须带 %1，Explorer 才能把文件路径传进来。
        assert!(body.contains("%1"));
    }

    /// F05：RegisteredApplications 必须指向应用能力声明，而不是 ProgID 本身。
    #[test]
    fn registered_applications_points_to_capabilities() {
        let body = code_only(&register_body().expect("注册宏"));
        let capabilities = "Software\\Classes\\Applications\\quicknote.exe\\Capabilities";
        // 应用说明与两个扩展名的映射都必须存在。
        assert!(body.contains(&format!(
            "\"{capabilities}\" \"ApplicationName\" \"QuickNote\""
        )));
        assert!(body.contains(&format!("\"{capabilities}\" \"ApplicationDescription\"")));
        assert!(body.contains(&format!(
            "\"{capabilities}\\FileAssociations\" \".md\" \"{FILE_ASSOCIATION_PROG_ID}\""
        )));
        assert!(body.contains(&format!(
            "\"{capabilities}\\FileAssociations\" \".markdown\" \"{FILE_ASSOCIATION_PROG_ID}\""
        )));
        // RegisteredApplications 的值必须指向 Capabilities 键。
        assert!(body.contains(&format!(
            "\"Software\\RegisteredApplications\" \"QuickNote\" \"{capabilities}\""
        )));
        assert!(
            !body.contains(&format!(
                "\"Software\\RegisteredApplications\" \"QuickNote\" \"Software\\Classes\\{FILE_ASSOCIATION_PROG_ID}\""
            )),
            "RegisteredApplications 不得直接指向 ProgID"
        );
    }

    /// F05：卸载只清理 QuickNote 自有注册，不还原其他应用的关联。
    #[test]
    fn uninstall_only_removes_own_registrations() {
        let body = code_only(&unregister_body().expect("清理宏"));
        assert!(body.contains(&format!(
            "DeleteRegKey HKCU \"Software\\Classes\\{FILE_ASSOCIATION_PROG_ID}\""
        )));
        assert!(body.contains(
            "DeleteRegValue HKCU \"Software\\Classes\\.md\\OpenWithProgids\" \"QuickNote.Markdown.1\""
        ));
        assert!(body.contains(
            "DeleteRegValue HKCU \"Software\\Classes\\.markdown\\OpenWithProgids\" \"QuickNote.Markdown.1\""
        ));
        // 应用级能力声明与 RegisteredApplications 条目只清理 QuickNote 自己的。
        assert!(
            body.contains("DeleteRegValue HKCU \"Software\\RegisteredApplications\" \"QuickNote\"")
        );
        assert!(
            body.contains("DeleteRegKey HKCU \"Software\\Classes\\Applications\\quicknote.exe\"")
        );
        // 不得删除通用类名，也不得写回扩展名默认值。
        assert!(
            !body.contains("Software\\Classes\\Markdown"),
            "不得删除通用类名 Markdown"
        );
        assert!(
            !body.contains("WriteRegStr"),
            "卸载阶段不得写回任何注册表值"
        );
        assert!(
            !body.to_lowercase().contains("userchoice"),
            "卸载脚本不得写入 UserChoice"
        );
    }

    /// F05：NSIS 在检查应用是否运行前调用前置钩子。用户仍可取消，不能提前修改关联。
    #[test]
    fn association_changes_run_only_in_post_lifecycle_hooks() {
        let script = code_only(HOOKS);
        assert!(macro_body(&script, "NSIS_HOOK_PREINSTALL").is_none());
        assert!(macro_body(&script, "NSIS_HOOK_PREUNINSTALL").is_none());

        for (hook, change) in [
            (
                "NSIS_HOOK_POSTINSTALL",
                "!insertmacro QN_RegisterFileHandling",
            ),
            (
                "NSIS_HOOK_POSTUNINSTALL",
                "!insertmacro QN_UnregisterFileHandling",
            ),
        ] {
            let body = macro_body(&script, hook).expect("缺少 NSIS 后置钩子");
            let commands: Vec<_> = body
                .lines()
                .map(str::trim)
                .filter(|line| !line.is_empty())
                .collect();
            assert_eq!(
                commands,
                [change, "!insertmacro QN_ShellNotifyAssocChanged"],
                "{hook}"
            );
        }
    }
}
