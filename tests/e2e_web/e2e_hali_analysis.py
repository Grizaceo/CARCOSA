"""Actual browser/engine analysis, step undo redo, notes and policy selection."""
import argparse
import asyncio
import json
from pathlib import Path
from playwright.async_api import async_playwright

# BASE y OUT se reciben explícitamente por CLI; nunca apuntar a un servicio
# o directorio personal por defecto.

async def run():
    checks, errors = [], []
    def check(value, label):
        checks.append({'check': label, 'pass': bool(value)})
        print(('PASS ' if value else 'FAIL ') + label, flush=True)
    async with async_playwright() as pw:
        browser = await pw.chromium.launch(executable_path='/usr/bin/chromium', headless=True, args=['--no-sandbox'])
        page = await browser.new_page(viewport={'width': 1440, 'height': 1000}, accept_downloads=True)
        page.on('pageerror', lambda e: errors.append(str(e)))
        await page.goto(BASE + '/static/hali/')
        await page.fill('#new-seed', '11')
        await page.select_option('#new-drawmode', 'FIXED')
        await page.select_option('#new-bot-policy', 'RANDOM')
        await page.click('#btn-watch-bots')
        await page.wait_for_function('HALI.app.state.view?._paused')
        await page.click('#analysis-panel summary')
        await page.wait_for_function("HALI.app.state.analysisReport?.policy.effective === 'RANDOM'")
        initial = await page.evaluate('HALI.analysis.observation(HALI.app.state.view, {state:HALI.app.state.rawState})')
        report = await page.evaluate('HALI.app.state.analysisReport')
        check(report['policy'] == {'requested': 'RANDOM', 'effective': 'RANDOM'}, 'UI requests RANDOM and server actually loads RANDOM')
        check(report['tension']['value'] == await page.evaluate('Number(HALI.app.state.rawState.tension_T.toFixed(4))'), 'visible tension matches live motor payload')
        check(report['keys']['toWin'] == 4 and report['umbral'] == 'F2_P' and report['seed'] == 11, 'engine objective, umbral and seed available')
        await page.wait_for_timeout(600)
        check(await page.evaluate('HALI.app.state.view.s') == 0, 'spectator is born paused')
        await page.click('#btn-advance-step')
        await page.wait_for_function('HALI.app.state.view.s === 1')
        forward = await page.evaluate('HALI.analysis.observation(HALI.app.state.view, {state:HALI.app.state.rawState})')
        await page.click('#btn-advance-back')
        await page.wait_for_function('HALI.app.state.view.s === 0')
        back = await page.evaluate('HALI.analysis.observation(HALI.app.state.view, {state:HALI.app.state.rawState})')
        check(initial == back, 'back restores exact observed state')
        check(await page.evaluate('!!HALI.app.state.analysisReport.reversal'), 'analysis distinguishes undo from new effects')
        check(await page.locator('#game-log-body .lg-act').count() == 0, 'undo removes undone actions from chronicle')
        await page.click('#btn-advance-step')
        await page.wait_for_function('HALI.app.state.view.s === 1')
        redo = await page.evaluate('HALI.analysis.observation(HALI.app.state.view, {state:HALI.app.state.rawState})')
        check(forward == redo, 'step-back-step is deterministic')
        await page.fill('#analysis-note', 'Pregunta para el creador: comparar con la carta física.')
        async with page.expect_download() as pending:
            await page.click('#btn-export-analysis')
        download = await pending.value
        dest = OUT / 'downloaded-note.json'
        await download.save_as(dest)
        payload = json.loads(dest.read_text())
        check(payload['note'].startswith('Pregunta para el creador') and payload['observation']['step'] == 1, 'note download preserves question and exact step')
        check('cards' not in json.dumps(payload['observation']) and '_seats' not in json.dumps(payload), 'export omits hidden deck contents and claims')
        await page.screenshot(path=str(OUT / 'analysis-browser.png'))
        await page.click('#btn-advance-resume')
        await page.wait_for_function('HALI.app.state.view.s >= 4')
        await page.click('#btn-advance-pause')
        await page.wait_for_function('HALI.app.state.view._paused')
        s = await page.evaluate('HALI.app.state.view.s')
        await page.wait_for_timeout(600)
        check(await page.evaluate('HALI.app.state.view.s') == s, 'auto advances and pause actually freezes')
        check(not errors, 'no browser JavaScript errors')
        await browser.close()
    OUT.mkdir(parents=True, exist_ok=True)
    (OUT / 'analysis-e2e.json').write_text(json.dumps({'checks':checks,'errors':errors}, indent=2))
    assert all(c['pass'] for c in checks), checks

if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--base', required=True, help='URL del servidor de pruebas aislado')
    parser.add_argument('--evidence-dir', required=True, type=Path)
    args = parser.parse_args()
    BASE = args.base.rstrip('/')
    OUT = args.evidence_dir
    asyncio.run(run())
