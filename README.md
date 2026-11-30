# Drupal Block Team Assigner

Chrome extension that assigns Drupal teams to blocks (and optionally pages) in bulk from a CSV. Works on any `https://*.ucalgary.ca` site, one site per run.

## Install

1. Open `chrome://extensions` and turn on **Developer mode**.
2. Click **Load unpacked** and select the `extension/` folder.
3. After updating the code, click ↻ on the extension and reload your Drupal tab.

## Use

1. Log in to your Drupal site in one tab, then click the extension icon to open the dashboard.
2. **Load your list**: a CSV with one URL and one team per row. Review or edit it in the **Targets** table.
3. **Pick the site tab.** The allowed site fills in automatically.
4. **Test (1 page)** first, then **Run all pages**. Test is a real run on the first page: it can save one block, and the page too if that option is on.
5. Check **Results → Needs attention**, then download the reports.

```csv
page_url,team_name
https://arts.ucalgary.ca/english, ENGL - 13
```

Team names must match the Drupal checkbox label exactly. Rows with a blank team are skipped.

## Options

**Check page settings before & after** (on by default): see below.

**Also set each page's own team** (off by default): saves the whole page, which can make Drupal restore a menu link or rebuild the URL. Not saved when:

- "Provide a menu link" or "Generate automatic URL alias" is on (`skipped_menu_risk`).
- The public URL doesn't match the page URL (`skipped_wrong_node`; needs the settings check on). If the public URL can't be read, it compares the alias with the end of the page URL, which is weaker.

## Page settings before / after

For each page, the extension opens the Edit form before and after processing, without saving it, and compares:

Title · Provide a menu link · Menu link title · Parent link · Weight · Enable in menu · Generate automatic URL alias · URL alias · **Public URL**

Click **Download page settings (before / after)**, during or after a run, to get `page_settings.csv` with one row per page per field:

| page_url | page_settings_status | page_team_status | field | before | after | changed |
|---|---|---|---|---|---|---|
| …/page | unchanged | already_set | Weight | -78 | -78 | no |
| …/other-page | changed | success | Menu link title | Contacts | Contact us | **YES** |

- Also included: `page_title` and `page_edit_url`.
- Filter `changed = YES` to see every difference. `pending` means there is no "after" value yet.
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
| `team_option_not_found` | Match the team name to the checkbox label |
| Run auto-paused | See the reason in Activity; adjust the limits in Advanced settings |

## Other tools

- `make_extension_input_csv.py`: converts a Drupal export to the input CSV (`--help` for options).
- `run_blocks_browser.py`: Playwright alternative. Run `pip install -r requirements.txt && playwright install chromium`, copy `config.example.json` to `config.json`, then run it.
