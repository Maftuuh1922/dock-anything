# Prompt pack — DockAnything untuk agent apa pun

| File | Untuk apa | Ukuran |
|---|---|---|
| `system.md` | System prompt lengkap: identitas, kontrak tool, spec blok, workflow, aturan, format laporan | ~4 KB |
| `agents.md` | `AGENTS.md` ringkas untuk repo (Hermes, Codex, opencode, Cursor) | ~1 KB |
| `skill.md` | Format skill (Hermes, Claude Code) dengan frontmatter | ~1,7 KB |
| `tasks.md` | 8 prompt siap tempel: faktur, surat, laporan, CV, edit, konversi massal, audit, agent kit | ~2 KB |
| `platforms.md` | Cara pasang di 9 platform: Hermes, Claude Code, Codex, opencode, Cursor, Gemini CLI, ChatGPT, Ollama, n8n | ~2 KB |

## Pakai cepat

```bash
dock kit .        # menulis AGENTS.md + .agent/skills/dock-anything/SKILL.md + .mcp.json
```

Mau ambil lewat HTTP (untuk agent yang hanya punya akses jaringan):

```bash
curl http://localhost:8000/api/v1/prompts            # daftar
curl http://localhost:8000/api/v1/prompts/system.md  # isi
```

## Prinsip yang sama di semua prompt

1. Tool dulu, OOXML belakangan.
2. Baca struktur sebelum menyunting.
3. Verifikasi sebelum menyerahkan; gagal = perbaiki, bukan laporkan.
4. Angka konsisten; placeholder eksplisit.
5. Laporan akhir: path, byte, blok, hasil verify.
