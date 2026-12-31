# S3 configuration catalog check

Run `npm run verify:s3-config-catalog` from the repository root.
The script uses the bundled Windows or macOS x64 rclone binary.
On other platforms, provide a matching binary:

```sh
node scripts/verify-s3-config-catalog.mjs --binary /path/to/rclone
```

The script requires rclone v1.74.1. It runs only `version` and `config providers`.
These commands read backend definitions. They do not dump configured remotes or contact storage services.

The check compares the specification table with all 78 S3 backend fields.
It checks field coverage, duplicates, types, raw defaults, groups and sensitive storage classification.
It also checks all 51 provider example names against the fixed version baseline.
The sensitive field list does not depend on upstream `IsPassword` flags.

A successful result does not prove SDK mappings, credential management, encryption, provider connectivity or transfers.
The runtime services still use their existing schema v1 contracts.
See `docs/specs/storage-workbench/16-s3-configuration-and-credentials.md` for the implementation stages.
