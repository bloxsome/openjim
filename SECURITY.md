# Security

If you find a security vulnerability in OpenJim, please do not open a public issue.

Report it privately through [GitHub Security Advisories](https://github.com/bloxsome/openjim/security/advisories/new). Include enough detail to reproduce the issue (affected route or package, steps, and expected vs. actual behavior).

## Scope

OpenJim handles tenant isolation (PostgreSQL row-level security), authentication and sessions, encrypted provider credentials, webhooks, and billing state. Reports in those areas are especially helpful.

Note that OpenJim is early-stage software and has not been proven in production yet (see [known gaps](README.md#known-gaps)).
