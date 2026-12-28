<div align="center">
  <img src="assets/logo.svg" alt="abap-rap-mcp" width="76" height="76" />

  <h1>abap-rap-mcp</h1>
  <p><strong>End-to-End SAP S/4HANA Cloud, BTP ABAP &amp; RAP Model Context Protocol (MCP) Server</strong></p>

  <p>
    <img src="https://img.shields.io/badge/version-1.12.0-0070F2?style=flat-square" alt="Version 1.12.0" />
    <img src="https://img.shields.io/badge/node-%3E%3D22.19-339933?style=flat-square&logo=node.js&logoColor=white" alt="Node >=22.19" />
    <img src="https://img.shields.io/badge/SAP-S%2F4HANA%20Cloud%20%7C%20BTP%20%7C%20On--Prem-0FAAFF?style=flat-square&logo=sap&logoColor=white" alt="SAP Platforms" />
    <img src="https://img.shields.io/badge/AI-Antigravity%20%7C%20Claude%20%7C%20ChatGPT%20%7C%20Cursor%20%7C%20Gemini-6E56CF?style=flat-square" alt="AI Clients" />
    <img src="https://img.shields.io/badge/license-MIT-2ea44f?style=flat-square" alt="MIT License" />
  </p>
</div>

---

**`abap-rap-mcp`** connects AI coding agents directly to **SAP S/4HANA Cloud Public Edition**, **SAP BTP ABAP Environment**, and **SAP On-Premise / Private Cloud** systems over the official **ABAP Development Tools (ADT)** REST API.

Built on the foundation of [arc-mcp/arc-1](https://github.com/arc-mcp/arc-1), it compresses the entire ABAP Cloud & RAP development lifecycle — **DDIC, CDS, RAP BOs, Service & SMBC Generators, Eclipse-free IAM & Authorizations, Fiori Launchpad Spaces/Pages, UI5 Deployment, Adobe Forms (`SFPF`), Communication Management, ATC Clean Core checks, and ABAP Unit** — into **12 token-efficient tools** and **22 bundled skills**.

---

## Why `abap-rap-mcp`?

- **12 Intent-Based Tools (Not 200+ Endpoint Wrappers)** — Keeps MCP context footprint small (~95% fewer schema tokens on method-level class edits via `edit_method`), plus an optional 1-tool `hyperfocused` mode.
- **Single-MCP Multi-System Routing & Hot-Reload** — Connect multiple DEV, TST, and On-Premise SAP systems through one MCP process (`~/.abap-rap-mcp/systems.json`). Package allowlists (`allowedPackages`) and newly added systems hot-reload on the very next tool call without restarting your IDE.
- **Automatic Foreground Browser SSO (`SAP_AUTO_SSO=true`)** — Detects expired cookies or SAML login redirects (`401` / HTML challenge), opens a foreground Chrome/Edge SSO window, captures fresh `MYSAPSSO2` / `SAP_SESSIONID*` cookies into a persistent profile, and transparently retries the request.
- **100% Eclipse-Free Cloud IAM & Fiori Launchpad** — Create, update, link, and **Publish Locally** (`publish_iam`) Authorization Fields (`AUTH_FIELD`), Authorization Objects (`SUSO`), Restriction Fields (`SIA5`), Restriction Types (`SIA2`), IAM Apps (`SIA6`), Business Catalogs (`SIA1`/`SIA7`), Business Role Templates (`SIA8`/`SIA9`/`SIAD`), and Launchpad Spaces/Pages (`UIST`/`UIPG`/`UIAD`).
- **Generators, Forms & UI5 Deployment** — Run SAP's native `ui-service`, `webapi-service`, and `smbc` (Business Configuration Maintenance Object) generators, bind RAP services & `.xdp`/`.xsd` layouts on `SFPF` Adobe Forms, and deploy packaged SAPUI5 apps via `BSP_DEPLOY`.
- **Fail-Closed Security & Clean Core Gates** — Read-only by default; every write, activation, publish, and delete verifies the target object's SAP package against `allowedPackages` before mutating.

---

## Supported SAP Environments

| Environment | `systemType` | Authentication | Object & Language Scope |
|---|---|---|---|
| **SAP S/4HANA Cloud Public Edition** | `btp` *(auto)* | Browser SSO (`SAP_AUTO_SSO=true`) or Comm. User | ABAP for Cloud Development (`cloudDevelopment`, C1 Clean Core), RAP, Cloud IAM (`SIA*`, `SUSO`, `AUTH`), Launchpad, `SFPF`, `SCO*`, `BSP_DEPLOY` |
| **SAP BTP ABAP Environment (Steampunk)** | `btp` *(auto)* | Service Key (`SAP_BTP_SERVICE_KEY_FILE`) or Browser SSO | ABAP for Cloud Development, RAP, Cloud IAM, Service Generators, Git (`abapGit` / `gCTS`), ATC |
| **SAP S/4HANA On-Premise / Private Cloud & ECC (7.50+)** | `onprem` *(auto)* | Basic Auth (`user` / `password`) or Cookie SSO | Full superset: RAP & modern ABAP **plus** classic `PROG`, `INCL`, `FUGR`, `FUNC`, `VIEW`, `SHLP`, `TRAN` |

> **Tip:** Multiple Cloud and On-Premise systems can coexist in the same `systems.json` and be targeted per call via `system: "<alias>"`.

---

## The 12 MCP Tools

| Tool | Scope | Responsibility |
|---|---|---|
| **`SAPRead`** | `read` / `data` | Read ABAP/CDS/DDIC/IAM source & metadata, unified version `diff`, `SYNTAX` checks, `API_STATE` (C0–C4), `INACTIVE_OBJECTS`, `TABLE_CONTENTS`, `TABLE_QUERY`. |
| **`SAPSearch`** | `read` | Wildcard object search, exact cross-package `tadir_lookup`, and full-text `source_code` search. |
| **`SAPContext`** | `read` | Pre-change intelligence: KTD documentation + dependency contracts (`deps`), CDS RAP blast-radius (`impact`), DDIC include trees (`structure`), live where-used (`usages`). |
| **`SAPNavigate`** | `read` | Go-to-`definition`, `references` (where-used with line snippets), code `completion`, class `hierarchy`, and object `relations`. |
| **`SAPWrite`** | `write` | `create`, `update`, `delete`, `batch_create` (`activateAtEnd`), `edit_method` / class-section surgery, `scaffold_rap_handlers`, `generate_behavior_implementation`, and SAP `generate` (`ui-service`, `webapi-service`, `smbc`). |
| **`SAPActivate`** | `write` | Single or atomic batch activation (`objects[]`), OData SRVB `publish_srvb` / `unpublish_srvb`, and IAM **Publish Locally** (`publish_iam`). |
| **`SAPDiagnose`** | `read` | `atc` / `atc_ci` Clean Core checks, `unittest` / `unittest_ci` (ABAP Unit + coverage), `dumps` (ST22), `traces` / `profiler`, `odata_perf`, `cds_sql`. |
| **`SAPLint`** | `read` / `write` | Offline `@abaplint/core` static check (`lint`, `lint_and_fix`, `list_rules`) and Pretty Printer formatting (`format`). |
| **`SAPQuery`** | `data` / `sql` | Freestyle read-only `sql` preview (when enabled), `application_log` (`SLG1` / `APLO`), and `long_text`. |
| **`SAPTransport`** | `transports` | CTS lifecycle: `list`, `get`, `create`, `check`, `history`, `reassign`, `remove_object`, `release`, `release_recursive`, `delete`. |
| **`SAPGit`** | `git` | `abapGit` and `gCTS` repository management, branch switching, status, pull, and push (auto-hidden when unavailable). |
| **`SAPManage`** | `admin` | Multi-system registry & session control: `systems` (list targets & `allowedPackages`), `login` (trigger Browser SSO), cache stats/clear. |

---

## Object & Lifecycle Coverage

| Domain | Object Types | Key Capabilities |
|---|---|---|
| **DDIC & Core Types** | `DOMA`, `DTEL`, `TABL`, `TABL/DS`, `TABL/DTT`, `TABL/DTI`, `TTYP`, `ENQU`, `MSAG`, `NROB` | Domains (fixed values/value tables), Data Elements (labels/search helps), Transparent Tables, Structures, Technical Settings, Secondary Indexes, Table Types, Lock Objects, Message Classes, Number Ranges. |
| **CDS & RAP Stack** | `DDLS`, `DCLS`, `DDLX`, `BDEF`, `CLAS`, `INTF`, `SRVD`, `SRVB` | CDS View Entities, Access Controls, UI Metadata Extensions, Managed/Unmanaged/Draft BDEFs, Behavior Pools (`edit_method`, `generate_behavior_implementation`), Service Definitions, OData V2/V4 Bindings + Publish. |
| **RAP & Config Generators** | `ui-service`, `webapi-service`, `smbc` | Preview (`dryRun: true`) and execute SAP's native RAP OData UI, Web API, and **Business Configuration Maintenance Object (`SMBC`)** stack generators from a DDIC table. |
| **IAM & Authorizations** | `AUTH` (`AUTH_FIELD`), `SUSO`, `SIA5`, `SIA2`, `SIA6`, `SIA1`, `SIA7`, `SIA8`, `SIA9`, `SIAD` | Full CRUD for Authorization Fields, Authorization Objects (`CPAE`), Restriction Fields, Restriction Types, IAM Apps (`EXT`/`MBC` with auths & restrictions), Business Catalogs, Business Role Templates, Role–Catalog & Role–Space Assignments + `SAPActivate(action="publish_iam")`. |
| **Fiori Launchpad & UI5** | `BSP_DEPLOY`, `BSP`, `UIST`, `UIPG`, `UIAD` | Zero-dependency in-memory PKZIP packaging & deployment to `/UI5/ABAP_REPOSITORY_SRV`, Launchpad Space Templates, Page Templates, and App Descriptor Items. |
| **Forms, Integration & BAdIs** | `SFPF`, `SCO1`, `SCO2`, `SCO3`, `HTTP`, `ENHO`, `ENHS`, `SAJC`, `SAJT`, `APLO`, `SKTD` (`KTD`) | Adobe Form Objects (`SRVD` binding + `.xdp` layout upload/download + `.xsd` schema), Communication Scenarios (`$publish`), Inbound/Outbound Services, UCON HTTP Services, C1 Cloud BAdI Implementations, Application Jobs, Application Logs, KTD Markdown docs. |
| **Classic On-Premise** | `PROG`, `INCL`, `FUGR`, `FUNC`, `VIEW`, `SHLP`, `TRAN`, `TYPE`, `XSLT` | Reports, Includes, Function Groups & Modules (structured signatures), Classic Views, Search Helps, Transactions, Type Groups, Transformations *(automatically hidden in `btp` mode)*. |

---

## Installation

### Option 1: Install as a Full AI Plugin (12 MCP Tools + 22 Skills + Clean Core Rules)

On first startup, `bin/abap-rap-mcp-plugin.mjs` automatically initializes `~/.abap-rap-mcp/systems.json` with hot-reload and Browser SSO enabled.

- **Google Antigravity**
  ```bash
  git clone https://github.com/gorkemgkc/abap-rap-mcp.git
  cd abap-rap-mcp
  npm run install:plugin
  ```
- **Claude Code & Claude Desktop**
  ```text
  /plugin marketplace add gorkemgkc/abap-rap-mcp
  /plugin install abap-rap-mcp@abap-rap-mcp
  ```
  *(For Claude Desktop `.mcpb`: run `npx @anthropic-ai/mcpb pack` and drop the bundle into **Settings → Extensions**.)*
- **OpenAI Codex / ChatGPT**
  ```bash
  codex plugin marketplace add gorkemgkc/abap-rap-mcp
  codex plugin add abap-rap-mcp@abap-rap-mcp
  ```
  *(For ChatGPT Web/Enterprise Connectors: run `npm run start:http` and connect the HTTPS `/mcp` endpoint.)*
- **Gemini CLI & Cursor**
  ```bash
  gemini extensions install https://github.com/gorkemgkc/abap-rap-mcp
  ```
  *(Cursor automatically detects `.cursor-plugin/plugin.json` and `.agents/plugins/marketplace.json`.)*

### Option 2: Standalone MCP Server (`mcp_config.json`)

```bash
npm ci --ignore-scripts
npm run build
```

<details>
<summary><strong>Show Multi-System <code>mcp_config.json</code> (Recommended)</strong></summary>

```json
{
  "mcpServers": {
    "abap-rap-mcp": {
      "command": "node",
      "args": ["/absolute/path/to/abap-rap-mcp/dist/index.js"],
      "env": {
        "SAP_SYSTEMS_FILE": "/Users/you/.abap-rap-mcp/systems.json",
        "SAP_AUTO_SSO": "true"
      }
    }
  }
}
```
</details>

<details>
<summary><strong>Show Single-System <code>mcp_config.json</code> (Environment Variables)</strong></summary>

```json
{
  "mcpServers": {
    "abap-rap-mcp": {
      "command": "node",
      "args": ["/absolute/path/to/abap-rap-mcp/dist/index.js"],
      "env": {
        "SAP_URL": "https://my123456.s4hana.cloud.sap",
        "SAP_CLIENT": "080",
        "SAP_COOKIE_FILE": "/Users/you/.abap-rap-mcp/cookies-dev.txt",
        "SAP_AUTO_SSO": "true",
        "SAP_ALLOW_WRITES": "true",
        "SAP_ALLOW_TRANSPORT_WRITES": "true",
        "SAP_ALLOWED_PACKAGES": "ZMY_PKG,ZAPP_*",
        "SAP_ALLOW_DATA_PREVIEW": "true",
        "SAP_ALLOW_FREE_SQL": "false"
      }
    }
  }
}
```
</details>

---

## Multi-System Configuration & Security (`systems.json`)

All connected SAP tenants and their per-system package boundaries live in `~/.abap-rap-mcp/systems.json`:
- **Zero-Restart Hot-Reload:** Editing `allowedPackages` or adding a new system takes effect immediately on the next MCP tool call without dropping active SAP sessions.
- **Fail-Closed Package Guard:** Every mutation verifies the target object's actual SAP package against `allowedPackages` (supports exact names and prefix wildcards like `ZAPP_*`).
- **Action Deny List:** Globally block specific mutations via `SAP_DENY_ACTIONS` (e.g. `SAPWrite.delete,SAPTransport.release`).

<details>
<summary><strong>Show Example <code>~/.abap-rap-mcp/systems.json</code> (S/4HANA Cloud SSO + On-Premise Basic Auth)</strong></summary>

When `SAP_AUTO_SSO=true`, `cookieFile` is optional for Cloud systems and defaults to `cookies-<alias>.txt` next to `systems.json`.

```json
{
  "defaultSystem": "cloud_dev",
  "defaults": {
    "allowWrites": true,
    "allowTransportWrites": true,
    "allowDataPreview": true,
    "allowFreeSQL": true
  },
  "systems": {
    "cloud_dev": {
      "label": "S/4HANA Public Cloud DEV",
      "url": "https://my123456.s4hana.cloud.sap",
      "client": "080",
      "allowedPackages": ["ZMY_CORE", "ZMY_RAP_*"]
    },
    "cloud_tst": {
      "label": "S/4HANA Public Cloud TST",
      "url": "https://my654321.s4hana.cloud.sap",
      "client": "100",
      "allowWrites": false,
      "allowedPackages": []
    },
    "onprem_dev": {
      "label": "S/4HANA 2023 On-Premise DEV",
      "url": "https://sapdev.corp.local:44300",
      "client": "100",
      "systemType": "onprem",
      "user": "DEVELOPER",
      "password": "YOUR_PASSWORD",
      "insecure": true,
      "allowedPackages": ["$TMP", "Z*"]
    }
  }
}
```
</details>

---

## Usage Recipes

<details>
<summary><strong>1. Generate a RAP OData V4 UI Service or SMBC Maintenance Object</strong></summary>

Always run with `dryRun: true` first to inspect the generated artifact names, then execute with `dryRun: false`:

```json
{
  "action": "generate",
  "generator": "smbc",
  "type": "TABL",
  "name": "ZMY_CONFIG_TBL",
  "package": "ZMY_PKG",
  "description": "Maintain Configuration Parameters",
  "dryRun": false
}
```
Supported generators: `"ui-service"` (RAP OData V4 UI), `"webapi-service"` (RAP OData Web API), `"smbc"` (Business Configuration Maintenance Object).
</details>

<details>
<summary><strong>2. Author Full IAM &amp; Authorization Stack + Publish Locally (<code>AUTH_FIELD</code> → <code>SUSO</code> → <code>SIA5</code> → <code>SIA2</code> → <code>SIA6</code> / <code>SIA1</code>)</strong></summary>

```json
// 1) Authorization Field (AUTH / AUTH_FIELD)
{
  "action": "create",
  "type": "AUTH_FIELD",
  "name": "ZAF_PLANT",
  "package": "ZMY_PKG",
  "source": "{\"dataElement\":\"ZDE_PLANT\"}"
}
```
```json
// 2) Authorization Object (SUSO — defaults to ABAP Cloud objectClass CPAE)
{
  "action": "create",
  "type": "SUSO",
  "name": "ZAO_PLANT",
  "package": "ZMY_PKG",
  "source": "{\"fields\":[\"ACTVT\",\"ZAF_PLANT\"],\"activities\":[\"01\",\"02\",\"03\"]}"
}
```
```json
// 3) Restriction Field (SIA5)
{
  "action": "create",
  "type": "SIA5",
  "name": "ZRF_PLANT",
  "package": "ZMY_PKG",
  "source": "{\"authField\":\"ZAF_PLANT\",\"isRangeSupported\":true}"
}
```
```json
// 4) Restriction Type (SIA2) + Local Publish
{
  "action": "create",
  "type": "SIA2",
  "name": "ZRT_PLANT",
  "package": "ZMY_PKG",
  "source": "{\"restrictionFields\":[\"ZRF_PLANT\"],\"authObjects\":[\"ZAO_PLANT\"],\"publish\":true}"
}
```
```json
// 5) IAM App (SIA6) with Authorizations & Restrictions + Local Publish
{
  "action": "create",
  "type": "SIA6",
  "name": "ZMY_APP_EXT",
  "package": "ZMY_PKG",
  "source": "{\"appType\":\"EXT\",\"serviceBinding\":\"ZUI_MY_APP_O4\",\"ui5AppId\":\"ZMY_FIORI_APP\",\"restrictions\":[\"ZRT_PLANT\"],\"authorizations\":[{\"authObject\":\"ZAO_PLANT\",\"activities\":[\"01\",\"02\",\"03\"]}],\"publish\":true}"
}
```
```json
// Standalone "Publish Locally" anytime via SAPActivate (SIA1 | SIA2 | SIA6 | SIA8)
{
  "action": "publish_iam",
  "type": "SIA1",
  "name": "ZBC_MY_CATALOG"
}
```
</details>

<details>
<summary><strong>3. Author Launchpad Space, Page &amp; Business Role Template (<code>UIST</code>, <code>UIPG</code>, <code>SIA8</code>, <code>SIA9</code>, <code>SIAD</code>)</strong></summary>

```json
// Business Role Template (SIA8) + Publish Locally
{
  "action": "create",
  "type": "SIA8",
  "name": "Z_BR_OPERATIONS",
  "package": "ZMY_PKG",
  "description": "Operations Specialist",
  "source": "{\"publish\":true}"
}
```
```json
// Assign Business Catalog to Business Role Template (SIA9)
{
  "action": "create",
  "type": "SIA9",
  "name": "Z_BR_OPERATIONS_0001",
  "package": "ZMY_PKG",
  "source": "{\"roleTemplateId\":\"Z_BR_OPERATIONS\",\"catalogId\":\"ZBC_MY_CATALOG\"}"
}
```
*(Create `UIST` Space Templates, `UIPG` Page Templates, and `SIAD` Role–Space Assignments using AFF JSON in `SAPWrite`.)*
</details>

<details>
<summary><strong>4. Create ABAP Cloud Form Object &amp; Upload/Download <code>.xdp</code> / <code>.xsd</code> (<code>SFPF</code>)</strong></summary>

```json
{
  "action": "create",
  "type": "SFPF",
  "name": "ZMY_INVOICE_FORM",
  "package": "ZMY_PKG",
  "serviceDefinition": "ZUI_INVOICE_FORM_SRVD",
  "source": "{\"layoutPath\":\"C:/forms/invoice.xdp\",\"fontEmbed\":true,\"reduceDataVolume\":true}",
  "activate": true
}
```
- Download `.xdp` layout: `SAPRead(type="SFPF", name="ZMY_INVOICE_FORM", include="layout")`
- Download `.xsd` data schema: `SAPRead(type="SFPF", name="ZMY_INVOICE_FORM", include="xsd")`
</details>

<details>
<summary><strong>5. Deploy a Fiori / SAPUI5 Application (<code>BSP_DEPLOY</code>)</strong></summary>

```json
{
  "action": "create",
  "type": "BSP_DEPLOY",
  "name": "ZMY_FIORI_APP",
  "package": "ZMY_PKG",
  "transport": "DEVK900123",
  "source": "{\"sourceDir\":\"C:/projects/my-fiori-app/dist\"}"
}
```
</details>

<details>
<summary><strong>6. Create Outbound Service &amp; Communication Scenario (<code>SCO3</code>, <code>SCO1</code>)</strong></summary>

```json
{
  "action": "create",
  "type": "SCO3",
  "name": "ZOB_EXTERNAL_REST",
  "package": "ZMY_PKG",
  "source": "{\"type\":\"REST\",\"urlPath\":\"/api/v1/orders\"}"
}
```
```json
{
  "action": "create",
  "type": "SCO1",
  "name": "ZCS_EXTERNAL_INTEGRATION",
  "package": "ZMY_PKG",
  "source": "{\"outboundServices\":[{\"obsID\":\"ZOB_EXTERNAL_REST\",\"obsType\":\"REST\"}],\"publish\":true}"
}
```
</details>

---

## Bundled Agent Skills (22 Skills)

Installable automatically with the plugin or standalone via `npx skills add gorkemgkc/abap-rap-mcp`. Full catalog in **[skills/README.md](skills/README.md)**.

| Category | Bundled Skills |
|---|---|
| **RAP, Analytics & Unit Tests** | `generate-rap-service`, `generate-rap-service-researched`, `generate-rap-logic`, `generate-cds-unit-test`, `generate-abap-unit-test`, `generate-analytics-star-schema`, `generate-cds-analytical-query` |
| **Analysis, SQL & Governance** | `explain-abap-code`, `debug-slow-sql`, `sap-object-documenter`, `sap-transport-review`, `sap-transport-overview` |
| **Clean Core & Modernization** | `sap-clean-core-atc`, `migrate-custom-code`, `sap-migration-dossier`, `sap-unused-code`, `migrate-segw-to-rap`, `convert-ui5-to-fiori-elements`, `modernize-ui5-app` |
| **System Context & Efficiency** | `bootstrap-system-context`, `setup-abap-mirror`, `analyze-chat-session` |

---

## Development

```bash
npm ci --ignore-scripts
npm run build
npm test
```

See [`.env.example`](.env.example) for all optional HTTP server, BTP Cloud Foundry, XSUAA/OIDC, rate-limit, and caching variables.

---

## Credits & Attribution

`abap-rap-mcp` builds upon **[arc-mcp/arc-1](https://github.com/arc-mcp/arc-1)** under the MIT License:

| Project | Author | Contribution |
|---|---|---|
| [arc-mcp/arc-1](https://github.com/arc-mcp/arc-1) | Marian Zeis | Core 12-tool ADT MCP architecture, safety ceiling, caching, and BTP foundation |
| [vibing-steampunk](https://github.com/oisee/vibing-steampunk) | Alice Vinogradova (oisee) & contributors | Original MCP server inspiration |
| [abap-adt-api](https://github.com/marcellourbani/abap-adt-api) | Marcello Urbani | TypeScript ADT API reference |
| [mcp-abap-adt](https://github.com/mario-andreschak/mcp-abap-adt) | Mario Andreschak | Early MCP server for ABAP ADT |
| [abaplint](https://github.com/abaplint/abaplint) | Lars Hvam | ABAP parser and linter (`@abaplint/core`) |

---

## Trademark Disclaimer & License

SAP, SAP S/4HANA, ABAP, SAP BTP, and SAP Fiori are trademarks or registered trademarks of SAP SE or an SAP affiliate company in Germany and other countries. This project is an independent open-source project and is not affiliated with, sponsored by, or endorsed by SAP SE.

Licensed under the [MIT License](LICENSE).
