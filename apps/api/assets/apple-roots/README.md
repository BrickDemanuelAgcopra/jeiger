# Apple root certificates

Public certificates from <https://www.apple.com/certificateauthority/>, used by
`AppleSignedData` (P78 · ADR-086) to verify App Store signed transactions,
renewal info and Server Notifications v2. Public by definition — nothing here is
a secret. `APPLE_ROOT_CERTS_DIR` points the verifier elsewhere; every `*.cer` in
the directory is loaded.

| File                 | Subject              | Expires     | SHA-256                                                                                           |
| -------------------- | -------------------- | ----------- | ------------------------------------------------------------------------------------------------- |
| `AppleRootCA-G3.cer` | Apple Root CA - G3   | 2039-04-30  | `63:34:3A:BF:B8:9A:6A:03:EB:B5:7E:9B:3F:5F:A7:BE:7C:4F:5C:75:6F:30:17:B3:A8:C4:88:C3:65:3E:91:79` |
| `AppleRootCA-G2.cer` | Apple Root CA - G2   | 2039-04-30  | `C2:B9:B0:42:DD:57:83:0E:7D:11:7D:AC:55:AC:8A:E1:94:07:D3:8E:41:D8:8F:32:15:BC:3A:89:04:44:A0:50` |

Downloaded 2026-09-19. Check a replacement with
`openssl x509 -inform DER -in <file> -noout -subject -enddate -fingerprint -sha256`
against the fingerprints Apple publishes before committing it.
