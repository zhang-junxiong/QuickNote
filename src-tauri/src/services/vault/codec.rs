//! QuickNote's deliberately narrow KeePass 4.1 profile. Encryption, Argon2id,
//! authenticated block verification and random salts/IVs are provided by keepass.
use super::{VaultEntry, MAX_ENTRIES, MAX_VAULT_BYTES};
use crate::domain::error::AppError;
use keepass::{
    config::{
        CompressionConfig, InnerCipherConfig, KdfConfig, OuterCipherConfig, VariantDictionary,
    },
    db::{fields, MemoryProtection, Meta},
    Database, DatabaseKey, DatabaseVersion,
};
use quick_xml::{events::Event, Reader};
use sha2::{Digest, Sha256};
use uuid::Uuid;
use zeroize::Zeroizing;

const MEMORY: u64 = 64 * 1024 * 1024;
const ITERATIONS: u64 = 3;
const LANES: u32 = 1;
const PROFILE: &str = "QuickNote";
const NAME: &str = "QuickNote Vault";
const AES256: [u8; 16] = Uuid::from_u128(0x31c1f2e6_bf71_4350_be58_05216afc5aff).into_bytes();
const ARGON2ID: [u8; 16] = Uuid::from_u128(0x9e298b19_56db_4773_b23d_fc3ec6f0a1e6).into_bytes();

fn invalid() -> AppError {
    AppError::invalid_argument(
        "保险库损坏或格式不受支持。请保留原文件，使用 QuickNote 创建的保险库。",
    )
}

fn metadata() -> Meta {
    Meta {
        generator: Some(PROFILE.into()),
        database_name: Some(NAME.into()),
        memory_protection: Some(MemoryProtection {
            protect_title: true,
            protect_username: true,
            protect_notes: true,
            ..Default::default()
        }),
        ..Default::default()
    }
}

fn valid_text(value: &str) -> bool {
    !value
        .chars()
        .any(|c| c.is_control() && !matches!(c, '\t' | '\n' | '\r'))
}

fn database(entries: &[VaultEntry]) -> Result<Database, AppError> {
    if entries.len() > MAX_ENTRIES {
        return Err(invalid());
    }
    let mut db = Database::new();
    db.config.outer_cipher_config = OuterCipherConfig::AES256;
    db.config.inner_cipher_config = InnerCipherConfig::ChaCha20;
    db.config.compression_config = CompressionConfig::None;
    db.config.kdf_config = KdfConfig::Argon2id {
        memory: MEMORY,
        iterations: ITERATIONS,
        parallelism: LANES,
        version: Default::default(),
    };
    // The only public custom data is the static profile version. Never include
    // workspace IDs, entry counts, labels, account names or password hints here.
    let mut profile = VariantDictionary::new();
    profile.set(PROFILE, 1u32);
    db.config.public_custom_data = Some(profile);
    db.meta = metadata();
    let mut root = db.root_mut();
    root.name = NAME.into();
    let mut remaining = MAX_VAULT_BYTES;
    for item in entries {
        let uuid = Uuid::parse_str(&item.id).map_err(|_| invalid())?;
        if uuid.is_nil() || uuid.to_string() != item.id {
            return Err(invalid());
        }
        let mut entry = root.add_entry_with_id(uuid.into()).map_err(|_| invalid())?;
        for (name, value) in [
            (fields::TITLE, &item.title),
            (fields::USERNAME, &item.username),
            (fields::PASSWORD, &item.secret),
            (fields::NOTES, &item.notes),
        ] {
            remaining = remaining.checked_sub(value.len()).ok_or_else(invalid)?;
            if !valid_text(value) {
                return Err(AppError::invalid_argument("保险库条目包含不支持的控制字符"));
            }
            entry.set_protected(name, value.as_str());
        }
    }
    Ok(db)
}

pub(super) fn encode(entries: &[VaultEntry], password: &str) -> Result<Vec<u8>, AppError> {
    let db = database(entries)?;
    let mut data = Vec::new();
    db.save(&mut data, DatabaseKey::new().with_password(password))
        .map_err(|_| AppError::invalid_argument("保险库加密失败，未写入文件"))?;
    if data.len() > MAX_VAULT_BYTES {
        return Err(AppError::invalid_argument(
            "加密后的保险库超过 4 MiB，请减少条目或备注长度",
        ));
    }
    Ok(data)
}

// Only expose data we can re-save losslessly. An unrelated KeePass file or
// an externally enriched database must never be flattened on the next edit.
fn entries(db: &Database) -> Result<Vec<VaultEntry>, AppError> {
    let root = db.root();
    if db.config.inner_cipher_config != InnerCipherConfig::ChaCha20
        || db.meta != metadata()
        || db.num_groups() != 1
        || db.num_entries() > MAX_ENTRIES
        || db.num_attachments() != 0
        || db.num_custom_icons() != 0
        || !db.deleted_objects.is_empty()
        || root.name != NAME
        || root.notes.is_some()
        || !root.tags.is_empty()
        || !root.custom_data.is_empty()
        || root.default_autotype_sequence.is_some()
        || root.icon().is_some()
    {
        return Err(invalid());
    }
    let mut result = Vec::with_capacity(db.num_entries());
    for entry in root.entries() {
        if entry.id().uuid().is_nil()
            || entry.fields.len() != 4
            || !entry.custom_data.is_empty()
            || !entry.tags.is_empty()
            || entry.autotype.is_some()
            || entry.icon().is_some()
            || entry.foreground_color.is_some()
            || entry.background_color.is_some()
            || entry.override_url.is_some()
            || !entry.quality_check
            || entry
                .history
                .as_ref()
                .is_some_and(|h| !h.get_entries().is_empty())
            || entry
                .fields
                .values()
                .any(|v| !v.is_protected() || !valid_text(v.get()))
        {
            return Err(invalid());
        }
        let field = |key| entry.get(key).map(str::to_owned).ok_or_else(invalid);
        result.push(VaultEntry {
            id: entry.id().uuid().to_string(),
            title: field(fields::TITLE)?,
            username: field(fields::USERNAME)?,
            secret: field(fields::PASSWORD)?,
            notes: field(fields::NOTES)?,
        });
    }
    if result.len() != db.num_entries() {
        return Err(invalid());
    }
    Ok(result)
}

// HMAC is checked before the inner XML is available. The library's full reader
// also accepts recursive groups, historical entries and gzip-compressed XML
// attachments. Reject those with a streaming scan before deserializing them.
fn check_xml(xml: &[u8]) -> Result<(), AppError> {
    let mut reader = Reader::from_reader(xml);
    let mut depth = 0usize;
    let mut groups = 0;
    let mut entry_count = 0;
    let mut fields = 0;
    loop {
        let event = reader.read_event().map_err(|_| invalid())?;
        match &event {
            Event::Start(e) | Event::Empty(e) => {
                let empty = matches!(event, Event::Empty(_));
                if !empty {
                    depth += 1;
                }
                if depth > 8 {
                    return Err(invalid());
                }
                match e.name().as_ref() {
                    "Group" => {
                        groups += 1;
                        if groups > 1 {
                            return Err(invalid());
                        }
                    }
                    "Entry" => {
                        entry_count += 1;
                        if entry_count > MAX_ENTRIES {
                            return Err(invalid());
                        }
                    }
                    "String" => {
                        fields += 1;
                        if fields > MAX_ENTRIES * 4 {
                            return Err(invalid());
                        }
                    }
                    "History" | "CustomIcons" | "CustomData" | "DeletedObjects" if empty => (),
                    "KeePassFile"
                    | "Meta"
                    | "Generator"
                    | "DatabaseName"
                    | "MemoryProtection"
                    | "ProtectTitle"
                    | "ProtectUserName"
                    | "ProtectPassword"
                    | "ProtectURL"
                    | "ProtectNotes"
                    | "Root"
                    | "UUID"
                    | "Name"
                    | "Times"
                    | "CreationTime"
                    | "LastModificationTime"
                    | "LastAccessTime"
                    | "ExpiryTime"
                    | "Expires"
                    | "UsageCount"
                    | "LocationChanged"
                    | "IsExpanded"
                    | "EnableAutoType"
                    | "EnableSearching"
                    | "Key"
                    | "Value"
                    | "QualityCheck" => (),
                    _ => return Err(invalid()),
                }
            }
            Event::End(_) => depth = depth.checked_sub(1).ok_or_else(invalid)?,
            Event::Eof if depth == 0 && groups == 1 && fields == entry_count * 4 => return Ok(()),
            Event::Text(_) | Event::Decl(_) => (),
            _ => return Err(invalid()),
        }
    }
}

pub(super) fn decode(bytes: &[u8], password: &str) -> Result<Vec<VaultEntry>, AppError> {
    if !is_vault_payload(bytes) {
        return Err(invalid());
    }
    // Do not expose dependency errors or malformed timestamp/inner header
    // panics to the IPC caller. Both reads operate on the very same immutable
    // bytes; the first only decrypts and authenticates, without parsing XML.
    std::panic::catch_unwind(|| {
        let key = DatabaseKey::new().with_password(password);
        let xml = Zeroizing::new(
            Database::get_xml(&mut &bytes[..], key.clone())
                .map_err(|_| AppError::invalid_argument("主密码不正确，或保险库已损坏"))?,
        );
        check_xml(&xml)?;
        drop(xml);
        let db = Database::parse(bytes, key).map_err(|_| invalid())?;
        entries(&db)
    })
    .unwrap_or_else(|_| Err(invalid()))
}

// KDBX takes its work factor, memory and compression settings from untrusted
// bytes, before the header HMAC can be checked. Accept exactly our writer's
// profile, including field sizes and absence of duplicate fields, before open.
fn sized<'a>(rest: &mut &'a [u8]) -> Option<&'a [u8]> {
    let size = u32::from_le_bytes(rest.split_off(..4)?.try_into().ok()?) as usize;
    rest.split_off(..size)
}

fn check_kdf(mut data: &[u8]) -> Option<()> {
    data = data.strip_prefix(&[0, 1])?;
    // VariantDictionary fields are emitted in an arbitrary order.
    let mut seen = 0u8;
    for _ in 0..6 {
        let kind = *data.split_off_first()?;
        let key = sized(&mut data)?;
        let value = sized(&mut data)?;
        seen |= match (kind, key) {
            (0x42, b"$UUID") if value == ARGON2ID => 1,
            (0x42, b"S") if value.len() == 32 => 2,
            (0x05, b"M") if value == MEMORY.to_le_bytes() => 4,
            (0x05, b"I") if value == ITERATIONS.to_le_bytes() => 8,
            (0x04, b"P") if value == LANES.to_le_bytes() => 16,
            (0x04, b"V") if value == 0x13u32.to_le_bytes() => 32,
            _ => return None,
        };
    }
    (seen == 63 && data == [0]).then_some(())
}

fn check_envelope(bytes: &[u8]) -> Option<()> {
    if bytes.len() > MAX_VAULT_BYTES
        || DatabaseVersion::parse(bytes).ok()? != DatabaseVersion::KDB4(1)
    {
        return None;
    }
    let mut data = bytes.get(12..)?;
    // Fixed order and lengths from the pinned keepass-rs KDBX4 writer.
    for tag in [2, 3, 7, 4, 11, 12, 0] {
        if *data.split_off_first()? != tag {
            return None;
        }
        let mut value = sized(&mut data)?;
        match tag {
            2 if value == AES256 => (),
            3 if value == [0; 4] => (),
            7 if value.len() == 16 => (),
            4 if value.len() == 32 => (),
            11 => check_kdf(value)?,
            12 => {
                value = value.strip_prefix(&[0, 1, 4])?;
                if sized(&mut value)? != PROFILE.as_bytes()
                    || sized(&mut value)? != 1u32.to_le_bytes()
                    || value != [0]
                {
                    return None;
                }
            }
            0 if value.is_empty() => (),
            _ => return None,
        }
    }
    let header = &bytes[..bytes.len() - data.len()];
    if data.split_off(..32)? != Sha256::digest(header).as_slice() {
        return None;
    }
    // Header MAC, a single encrypted data block and authenticated terminator.
    // Do not accept trailing bytes or a truncated stream without its final MAC.
    data.split_off(..64)?;
    let ciphertext = sized(&mut data)?;
    if ciphertext.is_empty() || !ciphertext.len().is_multiple_of(16) {
        return None;
    }
    data.split_off(..32)?;
    (sized(&mut data)?.is_empty() && data.is_empty()).then_some(())
}

/// Structural check for sync. Only decode with the master password authenticates content.
pub(super) fn is_vault_payload(bytes: &[u8]) -> bool {
    check_envelope(bytes).is_some()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::OnceLock;

    const PASSWORD: &str = "test-only passphrase 🗝️";

    fn sample() -> VaultEntry {
        VaultEntry {
            id: "edee6446-dc39-427b-80c2-877fce4e06af".into(),
            title: "🔒 研发服务".into(),
            username: "user@example.invalid".into(),
            secret: "  虚构密钥 <&> é \t\n  ".into(),
            notes: "保留第一行\r\n第二行\n 💡 ".into(),
        }
    }

    fn fixture() -> &'static [u8] {
        static FILE: OnceLock<Vec<u8>> = OnceLock::new();
        FILE.get_or_init(|| encode(&[sample()], PASSWORD).unwrap())
    }

    #[test]
    fn kdbx_preserves_ids_whitespace_unicode_and_does_not_write_plaintext() {
        let bytes = fixture();
        assert!(is_vault_payload(bytes));
        let item = sample();
        for field in [&item.title, &item.username, &item.secret, &item.notes] {
            assert!(!bytes
                .windows(field.len())
                .any(|part| part == field.as_bytes()));
        }
        assert!(decode(bytes, PASSWORD).unwrap() == [item]);
        let second = encode(&[sample()], PASSWORD).unwrap();
        assert_ne!(bytes, second);
        let mut another = sample();
        another.id = Uuid::new_v4().to_string();
        another.notes.clear();
        another.username.clear();
        let expected = [sample(), another];
        let data = encode(&expected, PASSWORD).unwrap();
        assert!(decode(&data, PASSWORD).unwrap() == expected);
    }

    #[test]
    fn wrong_key_and_modified_ciphertext_are_rejected_without_echoing_secrets() {
        let mut data = fixture().to_vec();
        let bad_key = "a deliberately different key";
        let error = decode(&data, bad_key).err().unwrap();
        assert!(!error.message.contains(bad_key));
        let offset = data.len() - 40;
        data[offset] ^= 1;
        assert!(is_vault_payload(&data)); // sync checks the envelope, unlock verifies the MAC.
        assert!(decode(&data, PASSWORD).is_err());
        let mut bad_end_mac = fixture().to_vec();
        let end = bad_end_mac.len() - 36;
        bad_end_mac[end] ^= 1;
        assert!(is_vault_payload(&bad_end_mac));
        assert!(decode(&bad_end_mac, PASSWORD).is_err());
    }

    #[test]
    fn empty_and_larger_than_one_mib_vaults_round_trip() {
        assert!(decode(&encode(&[], PASSWORD).unwrap(), PASSWORD)
            .unwrap()
            .is_empty());
        let mut records = Vec::new();
        for _ in 0..86 {
            let mut item = sample();
            item.id = Uuid::new_v4().to_string();
            item.notes = "合成".repeat(2100);
            records.push(item);
        }
        let data = encode(&records, PASSWORD).unwrap();
        assert!(data.len() > 1024 * 1024);
        assert!(decode(&data, PASSWORD).unwrap() == records);
    }

    #[test]
    fn streaming_preflight_rejects_recursive_groups_and_compressed_xml_attachments() {
        for xml in [
            "<Group><Group/></Group>",
            "<Group><Binaries><Binary Compressed=\"True\">AA==</Binary></Binaries></Group>",
            "<Group><History><Entry/></History></Group>",
            "<Group><CustomData><Item/></CustomData></Group>",
            "<Group><Entry><String/></Entry></Group>",
            "<Group><x:Binary/></Group>",
        ] {
            assert!(check_xml(xml.as_bytes()).is_err());
        }
    }

    #[test]
    fn malformed_envelopes_and_unbounded_parameters_fail_before_open() {
        let bytes = fixture();
        assert!(!is_vault_payload(b"plaintext with a .kdbx extension"));
        assert!(!is_vault_payload(&[bytes, &[0]].concat()));
        assert!(!is_vault_payload(&vec![0; MAX_VAULT_BYTES + 1]));
        for size in 0..bytes.len() {
            assert!(!is_vault_payload(&bytes[..size]));
        }
        // Recompute the unkeyed header hash so these checks cannot pass
        // merely because the test input has a stale checksum.
        let mut rest = &bytes[12..];
        for _ in 0..7 {
            rest = &rest[1..];
            sized(&mut rest).unwrap();
        }
        let header_len = bytes.len() - rest.len();
        for (prefix, value) in [
            (
                b"\x05\x01\0\0\0M\x08\0\0\0".as_slice(),
                u64::MAX.to_le_bytes().to_vec(),
            ),
            (
                b"\x05\x01\0\0\0I\x08\0\0\0",
                u64::MAX.to_le_bytes().to_vec(),
            ),
            (
                b"\x04\x01\0\0\0P\x04\0\0\0",
                u32::MAX.to_le_bytes().to_vec(),
            ),
            (b"\x05\x01\0\0\0I", 1u32.to_le_bytes().to_vec()),
            (b"\x03\x04\0\0\0", 1u32.to_le_bytes().to_vec()),
            (b"QuickNote\x04\0\0\0", 2u32.to_le_bytes().to_vec()),
        ] {
            let mut changed = bytes.to_vec();
            let start = bytes[..header_len]
                .windows(prefix.len())
                .position(|w| w == prefix)
                .unwrap()
                + prefix.len();
            changed[start..start + value.len()].copy_from_slice(&value);
            let hash = Sha256::digest(&changed[..header_len]);
            changed[header_len..header_len + 32].copy_from_slice(&hash);
            assert!(!is_vault_payload(&changed));
        }
    }

    #[test]
    fn unsupported_database_features_are_not_silently_discarded() {
        let original = database(&[sample()]).unwrap();
        let id = original.root().entry_ids().next().unwrap();
        let mut nested = original.clone();
        nested.root_mut().add_group().name = "Other".into();
        assert!(entries(&nested).is_err());
        let mut custom = original.clone();
        custom.entry_mut(id).unwrap().set_protected("Extra", "test");
        assert!(entries(&custom).is_err());
        let mut attachment = original;
        attachment
            .entry_mut(id)
            .unwrap()
            .add_attachment("example", keepass::db::Value::protected(vec![1u8]));
        assert!(entries(&attachment).is_err());
        assert!(entries(&Database::new()).is_err());
    }

    #[test]
    fn invalid_fields_or_duplicate_ids_do_not_produce_a_database() {
        assert!(encode(&[sample(), sample()], PASSWORD).is_err());
        let mut item = sample();
        item.secret.push('\0');
        assert!(encode(&[item], PASSWORD).is_err());
    }
}
