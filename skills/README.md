# abap-rap-mcp Skills

Best-practice agent skills for SAP S/4HANA Cloud Public Edition, SAP BTP ABAP Environment, and ABAP RAP development workflows with **`abap-rap-mcp`**.

Each skill is a directory containing a `SKILL.md` file with YAML frontmatter. Agents discover them by `description` and load them on demand.

## Install via the `skills` CLI (any agent)

```bash
# Install all abap-rap-mcp skills into the current project
npx skills add gorkemgkc/abap-rap-mcp

# Install globally (available in every project)
npx skills add gorkemgkc/abap-rap-mcp -g

# Install a single skill
npx skills add gorkemgkc/abap-rap-mcp -s generate-rap-service
```

## Manual Install

Copy any `skills/<skill-name>/` directory into your AI coding assistant's skills directory:

| Tool | Project install | Global install |
|---|---|---|
| Antigravity / Gemini CLI | `.agents/skills/<name>/` | `~/.gemini/config/skills/<name>/` |
| Claude Code | `.claude/skills/<name>/` | `~/.claude/skills/<name>/` |
| Cursor | `.agents/skills/<name>/` | `~/.cursor/skills/<name>/` |
| GitHub Copilot (VS Code / Eclipse) | `.agents/skills/<name>/` | `~/.copilot/skills/<name>/` |
| OpenAI Codex (CLI) | `.agents/skills/<name>/` | `~/.codex/skills/<name>/` |

```bash
git clone https://github.com/gorkemgkc/abap-rap-mcp.git /tmp/abap-rap-mcp
mkdir -p .agents/skills
cp -r /tmp/abap-rap-mcp/skills/generate-rap-service .agents/skills/
```

## Available Skills

### Creating & Generating

| Skill | What it does |
|---|---|
| [generate-rap-service](generate-rap-service/SKILL.md) | Creates a complete RAP OData service stack (`TABL`, `DDLS`, `BDEF`, `SRVD`, `SRVB`, behavior pool `CLAS`) from natural language |
| [generate-rap-service-researched](generate-rap-service-researched/SKILL.md) | Researches target system conventions, packages, and ATC configuration first, builds an approved plan, then generates the RAP stack |
| [generate-rap-logic](generate-rap-logic/SKILL.md) | Implements determinations, validations, and actions in an existing RAP behavior pool |
| [generate-cds-unit-test](generate-cds-unit-test/SKILL.md) | Generates ABAP Unit tests for CDS entities using the CDS Test Double Framework |
| [generate-abap-unit-test](generate-abap-unit-test/SKILL.md) | Generates ABAP Unit tests for ABAP classes with dependency analysis and test doubles |
| [generate-analytics-star-schema](generate-analytics-star-schema/SKILL.md) | Generates analytical CDS cube, dimension, and text views in one atomic `batch_create` + `activateAtEnd` pass |
| [generate-cds-analytical-query](generate-cds-analytical-query/SKILL.md) | Generates `provider contract analytical_query` projection views on top of an analytical cube |

### Analyzing & Understanding

| Skill | What it does |
|---|---|
| [explain-abap-code](explain-abap-code/SKILL.md) | Reads an ABAP/CDS/RAP object, resolves dependencies via `SAPContext`, and produces a structured explanation |
| [debug-slow-sql](debug-slow-sql/SKILL.md) | Diagnoses slow ABAP SQL or Fiori Elements OData requests (`odata_perf`, `cds_sql`, SQL trace, profiler) |
| [migrate-custom-code](migrate-custom-code/SKILL.md) | Runs ATC readiness checks, groups findings by priority, and proposes Clean Core replacements |
| [sap-migration-dossier](sap-migration-dossier/SKILL.md) | Creates reviewed ECC → S/4HANA migration dossiers with usage, ATC, Clean Core levels, and reports |
| [sap-object-documenter](sap-object-documenter/SKILL.md) | Batch-documents custom packages/objects as Markdown |
| [sap-transport-review](sap-transport-review/SKILL.md) | Reviews transport requests or unactivated drafts as per-object unified diffs + risk checks |
| [sap-transport-overview](sap-transport-overview/SKILL.md) | System-wide inventory of open transports with conflict and staleness flags |

### Clean Core & Legacy Modernization

| Skill | What it does |
|---|---|
| [sap-clean-core-atc](sap-clean-core-atc/SKILL.md) | Classifies custom objects into Clean Core Levels A–D using ATC evidence |
| [sap-unused-code](sap-unused-code/SKILL.md) | Identifies unused custom objects via SCMON/SUSG runtime statistics + static where-used |
| [migrate-segw-to-rap](migrate-segw-to-rap/SKILL.md) | Reverse-engineers legacy SEGW OData V2 services into modern RAP OData V4 stacks |
| [convert-ui5-to-fiori-elements](convert-ui5-to-fiori-elements/SKILL.md) | Generates annotation-driven Fiori Elements V4 List Report / Object Page apps |
| [modernize-ui5-app](modernize-ui5-app/SKILL.md) | Modernizes legacy freestyle SAPUI5 JavaScript apps to SAPUI5 TypeScript |

### System Context & Quality

| Skill | What it does |
|---|---|
| [bootstrap-system-context](bootstrap-system-context/SKILL.md) | Probes release, installed components, feature flags, and lint preset into `system-info.md` |
| [setup-abap-mirror](setup-abap-mirror/SKILL.md) | Pulls a local abapGit-style mirror of a package for offline IDE context |
| [analyze-chat-session](analyze-chat-session/SKILL.md) | Reviews tool calls in a session to surface efficiency improvements |
