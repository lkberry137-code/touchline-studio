# FM Save Exports (`data/`)

Drop your Football Manager exported snapshots here, organized by episode:

```
data/
├── ep01/
│   ├── league_table.html
│   ├── fixtures.html
│   ├── squad_stats.html
│   └── notes.md          # Optional quick bullet notes on injuries, clauses, or board chat
└── ep02/
    ├── league_table.html
    ├── fixtures.html
    └── squad_stats.html
```

## How to Export from Football Manager
1. Open the view you want in FM (League Table, Schedule, Squad Stats, Finances, Transfers).
2. Press `Ctrl + P` (or `FM` menu → **Print Screen**).
3. Choose **Web Page** (`.html`) and save it into `data/epXX/`.

Once you have two episode folders (or even just one snapshot + `notes.md`), we can diff them to generate an `episode_brief.json` and draft the next episode script grounded strictly in your save data.
