# Pasang prompt ini di setiap agent

Semua jalur memakai file yang sama: `prompts/system.md` (lengkap), `prompts/agents.md`
(ringkas untuk repo), `prompts/skill.md` (format skill).

## Hermes Agent

```bash
mkdir -p ~/.hermes/skills/documents/dock-anything
cp prompts/skill.md ~/.hermes/skills/documents/dock-anything/SKILL.md
```

MCP: tambahkan ke config Hermes

```yaml
mcp_servers:
  dock-anything:
    command: npx
    args: ["-y", "dock-anything", "mcp", "."]
    env: { DOCK_WORKSPACE: "." }
```

## Claude Code

```bash
cp prompts/agents.md CLAUDE.md
mkdir -p .claude/skills/dock-anything && cp prompts/skill.md .claude/skills/dock-anything/SKILL.md
claude mcp add dock-anything -- npx -y dock-anything mcp .
```

## OpenAI Codex CLI

```bash
cp prompts/agents.md AGENTS.md
# ~/.codex/config.toml
# [mcp_servers.dock-anything]
# command = "npx"
# args = ["-y", "dock-anything", "mcp", "."]
```

## opencode

```bash
cp prompts/agents.md AGENTS.md
# opencode.json
# { "mcp": { "dock-anything": { "type": "local", "command": ["npx","-y","dock-anything","mcp","."] } } }
```

## Cursor

```bash
mkdir -p .cursor/rules
cp prompts/agents.md .cursor/rules/dock-anything.mdc   # tambahkan header "globs: **/*"
# .cursor/mcp.json — sama seperti contoh opencode
```

## Gemini CLI

```bash
cp prompts/agents.md GEMINI.md
```

## ChatGPT / Claude.ai (tanpa tool)

Tempel isi `prompts/system.md` ke **Custom instructions** atau **Project instructions**.
Tanpa tool, model tetap menghasilkan spec JSON yang bisa kamu render sendiri:

```bash
curl -X POST http://localhost:8000/api/v1/render?format=docx \
  -H 'content-type: application/json' -d @spec.json -o out.docx
```

## Ollama / OpenWebUI / LM Studio

Tempel `prompts/system.md` ke kolom **System prompt** model. Untuk tool calling, pakai
`dock mcp` sebagai server MCP lokal.

## n8n / Make / Zapier

Pakai node HTTP:

```text
POST http://localhost:8000/api/v1/render?format=docx
Content-Type: application/json
{ "title": "...", "blocks": [ ... ] }
```

Lalu tempel `prompts/system.md` sebagai system message di node AI.
