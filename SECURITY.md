# Security Policy

## Supported versions

| Version | Supported |
|---|---|
| 0.2.x | Yes |
| < 0.2 | No |

Until the first stable release, security fixes are made on the latest `0.2.x` release only.

## Reporting a vulnerability

Please use GitHub's private **Security → Report a vulnerability** form. Do not disclose vulnerabilities, credentials, private memory content, or exploit details in a public issue.

If private vulnerability reporting is not yet enabled, open a public issue containing only the sentence “Please enable a private security contact channel.” Do not include the vulnerability details.

Please include, when possible:

- affected version and operating system;
- a minimal reproduction using synthetic data;
- expected and observed impact;
- whether the issue can expose or corrupt memory files, credentials, or generated Skills;
- any suggested mitigation.

You should receive an acknowledgement within 72 hours and a status update within 7 days. Timelines may change with severity and maintainer availability. Please allow a reasonable remediation window before public disclosure.

## Security model

- Automatic remote LLM processing is disabled by default.
- Local memory files are trusted user data and may contain sensitive information.
- Non-loopback LLM endpoints must use HTTPS.
- Generated Skills require explicit two-stage confirmation and never overwrite unregistered Skill directories.
- Release assets include a SHA-256 checksum and GitHub build-provenance attestation.

Users should keep OpenCode and this plugin updated, protect `~/.opencode-memory/` as sensitive data, and never attach real memory files or authentication files to public reports.
