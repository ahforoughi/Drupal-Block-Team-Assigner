# Drupal Block Team Assigner

Chrome extension that assigns Drupal teams to blocks (and optionally pages) in bulk from a CSV. Works on any `https://*.ucalgary.ca` site, one site per run.

## Install

1. Open `chrome://extensions` and turn on **Developer mode**.
2. Click **Load unpacked** and select the `extension/` folder.
3. After updating the code, click ↻ on the extension and reload your Drupal tab.

## Use

1. Log in to your Drupal site in one tab, then click the extension icon to open the dashboard.
2. **Pages**: load a CSV with one URL and one team per row. Review or edit it in the **Targets** table.
3. **Site tab**: pick the open Drupal tab. The allowed site fills in automatically.
4. **Action**: pick the run mode, then **Test 1 page**, then **Run all**. Test is a real run on the first page and can save it, except in Page setting capture.
5. Check **Results → Needs attention**, then use the **Download** buttons there.

```csv
page_url,team_name
https://arts.ucalgary.ca/english, ENGL - 13
```

Team names must match the Drupal checkbox label exactly. Rows with a blank team are skipped.

**Node URLs (recommended for page modes).** A row can use the node's edit URL instead of its public URL, e.g. `https://sapl.ucalgary.ca/node/269/edit, SAPL - 5`. In the page modes the run goes straight to the edit form: one page load fewer per page, and redirects or URLs changed by an earlier save don't matter, because the node ID identifies the page. In Block assignment the run opens `/node/269`, where the blocks are.

## Find pages missing a team

Under **1 · Pages**, open **Find pages missing a team**:

1. Pick the site tab (step 2), then click **Load teams** and choose the team.
2. Optional: **Published only** (on by default), a **Path** such as `/nursing`, and the **Batch size** (default 50).
3. Click **Find pages**. The tool reads the site's content list (**Content → Basic page**) twice, all pages and pages already tagged with the team, and keeps the pages that don't have it. Read-only; large sites can take a minute or two.
4. **Download CSVs** saves `<site>_<team>_batch_01.csv`, `_02`, … (node edit URLs, ready to load) plus `<site>_<team>_missing_list.csv` (node ID, title, public URL) for review. Or **Load batch 1 into Targets** to run it now.

## Export pages and save their HTML

Under **1 · Pages**, open **Export pages and save their HTML**. Everything here is read-only.

1. Pick the site tab (step 2). Optional: **Load teams** and choose a team (default **Any team**), **Published only**, and a **Path** such as `/english`.
2. Click **Export CSV**. This runs the same export as the **CSV** button under **Content**, then keeps basic pages only (and published only, if ticked). The site's export applies the team filter but ignores the type and status filters, so the tool filters those itself.
3. **Download CSV + edit URLs** saves the site's export with an extra **Edit URL** column (`https://<site>/node/<id>/edit`).
4. **Save page HTML (.zip)** opens each page's edit form (a plain read, nothing is saved) and downloads `<site>_<team>_pages_<date>_html.zip` with one `node-<id>-edit.html` per page plus `index.csv` (node ID, title, public URL, edit URL, file, HTTP status). Pages that fail, or that redirect to the login page, are listed in `index.csv` with a note. **Stop** downloads what it has so far as `_partial.zip`.

## Run modes

Each run does one job. Choose it under **3 · Action**. Hover the mode's description for more detail.

| Mode | What it changes | Notes |
|---|---|---|
| **Block assignment** (default) | Block teams | Never opens or saves the page itself |
| **Page setting capture** | Nothing | Read-only baseline of every page's settings and public URL |
| **Page assignment (safe)** | Page team | Skips pages with "Provide a menu link" or "Generate automatic URL alias" on (`skipped_menu_risk`) |
| **Page assignment (override)** | Page team, on every page | Also saves those pages; see the guards below |

Both page assignment modes leave blocks alone, compare settings and public URL before and after every page, and never save a page when:

- its "before" settings couldn't be read (`skipped_no_snapshot`), or
- its public URL doesn't match the CSV URL (`skipped_wrong_node`).

**Override guards**

Saving a page with a menu link or automatic alias can make Drupal re-create a deleted menu link or rebuild the URL. The tool can't undo that. So in override mode:

- **Confirmation:** a dialog asks before every Test or Run.
- **Pause on problem:** the run pauses after the first page whose settings or public URL changed, or that was saved but couldn't be verified. Fix or review that page, then **Resume** (continues with the next page) or **Stop**. This pause can be turned off; see [Pausing and alerts](#pausing-and-alerts).
- **Run all lock:** **Run all** stays locked on each site until a **Test 1 page** in override mode actually saves a page (`success`) with nothing changed. Pick a test page that doesn't have the team yet.

## Pausing and alerts

These checkboxes are under **4 · Run** (hover each for details), and the dashboard remembers them.

| Option | Default | What it does |
|---|---|---|
| **Pause if settings change** | On | Shown in override mode only. Pauses after a page whose settings or public URL changed, or that was saved but couldn't be verified. When off, the run keeps going; the page is still logged and flagged `YES` in `page_settings.csv`. |
| **Pause on errors** | On | Any mode. Pauses on a high error rate, repeated `team_option_not_found`, or repeated connection errors. Set the thresholds in **Advanced settings**. |
| **Sound** | On | Two tones, twice, on a pause; a short chime at the end. Ticking the box plays a preview. Sound starts working after your first click on the dashboard. |

- Untick both pause boxes to run a whole list unattended.
- You can change these while a run is paused; **Resume** uses the new settings.
- The settings are saved with the run, so they stay in effect even if Chrome restarts the extension in the background.

## Page settings before / after

Page setting capture and both page assignment modes open each page's Edit form, without saving it from there, and record:

Title · Provide a menu link · Menu link title · Parent link · Weight · Enable in menu · Generate automatic URL alias · URL alias · **Public URL** · **Teams** (all ticked teams) · **Has target team** (`yes` / `no` / `team not found` for the team in your list)

To get the list of pages that still need their team, run **Page setting capture**, download `page_settings.csv`, and filter `field = Has target team` and `before = no`.

In **Page setting capture** mode only "before" is recorded (`page_settings_status` = `captured`). In the page assignment modes both are.

In **Results**, click **Download: Page settings**, during or after a run, to get `page_settings.csv` with one row per page per field:

| page_url | page_settings_status | page_team_status | field | before | after | changed |
|---|---|---|---|---|---|---|
| …/page | unchanged | already_set | Weight | -78 | -78 | no |
| …/other-page | changed | success | Menu link title | Contacts | Contact us | **YES** |

- Also included: `page_title`, `page_edit_url` and `target_team`.
- Filter `changed = YES` to see every difference. `expected` marks the team we just added (Teams gains exactly that team, Has target team goes no → yes); it doesn't count as a change. `pending` means there is no "after" value yet.
- A page with no snapshot gets one row with the reason (`no_edit_url`, `capture_failed`).

**Limits**

- **Public URL** is where `/node/<id>` redirects. If that can't be read, `changed` is `unknown` and the page is listed under Needs attention (`public_url_unknown`).
- Compares only right before and right after a page is processed. Earlier or later changes aren't seen, and someone else's edit in between would show up.
- Doesn't record whether other menu items changed, only this page's own settings.

## Reports

| File | Contents |
|---|---|
| `page_settings.csv` | Before/after per page per field |
| `output.csv` | One row per page: block counts, page-team status, before/after columns |
| `run_log.csv` | One row per action: status and notes |

## Troubleshooting

| Problem | Fix |
|---|---|
| "Receiving end does not exist" | Reload the extension, then the Drupal tab |
| Blocks not found | Increase **Render wait (ms)** to 2000–3000 |
| "Page did not finish loading in 60s" | The run moved on after 60 s instead of hanging; that page is reported. Re-run it on its own if needed |
| Page finder: "Access denied" | Log in to the site in the selected tab, then try again |
| `team_option_not_found` | Match the team name to the checkbox label |
| Run auto-paused | See the reason in Activity. Resume, or untick that pause under *4 · Run* (see [Pausing and alerts](#pausing-and-alerts)) |
| Download buttons greyed out after a run | Reload the dashboard; the last run's results are kept until the next run starts |

## Other tools

- `make_extension_input_csv.py`: converts a Drupal export to the input CSV (`--help` for options).
- `run_blocks_browser.py`: Playwright alternative. Run `pip install -r requirements.txt && playwright install chromium`, copy `config.example.json` to `config.json`, then run it.
