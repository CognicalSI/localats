# LocalATS public repository

This repository contains the Apache-2.0 browser checker in `apps/browser`, the SDKs, the CLI, the local MCP server, schemas, and the agent skill.

## Public source boundary

- Build from this repository and its package dependencies. Keep private projects independent.
- Keep credentials, résumé data, private datasets, model weights, and local machine paths out of commits. Use synthetic fixtures and publish model artifacts separately from source.
- The MCP server runs locally over stdio.

## Development

- Preserve the versioned schemas in `packages/spec/schema/` and use the shared conformance fixtures when changing SDK behavior.
- Keep the browser, CLI, and MCP server aligned with the published SDKs. Pin and verify model packs. Preserve the MCP server's explicit file access and document-text permissions.
- From the repository root, run `npm ci`, `npm run build`, `npm run check`, and `npm test`. Run Python conformance with `PYTHONPATH=packages/sdk-py python3 -m unittest discover -s packages/sdk-py/conformance_tests`.
- Source uploads, package releases, and production deployments require owner approval.
