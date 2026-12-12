"""Real HALI + engine E2E. No injected frames, legal actions or catalog.
Run: uv run --with playwright python tests/e2e_web/e2e_hali_rules.py \
    --base http://127.0.0.1:8766 --evidence /absolute/scratch/evidence.json
Use an isolated server (cwd scratch, no DATABASE_URL). Creates test games there.
Only /rulebook failure is intercepted, to exercise the honest error path.
"""
import argparse
import asyncio
import json
import os
from pathlib import Path
from urllib.parse import urlparse
from playwright.async_api import async_playwright


async def run(base, evidence):
    results, errors, acts = [], [], []
    def check(condition, label):
        results.append({'check': label, 'pass': bool(condition)})
        print(('PASS ' if condition else 'FAIL ') + label, flush=True)
    async with async_playwright() as pw:
        browser = await pw.chromium.launch(executable_path='/usr/bin/chromium', headless=True, args=['--no-sandbox'])
        context = await browser.new_context(viewport={'width':1440,'height':1000})
        page = await context.new_page()
        # La lista de partidas guardadas es de operador: la credencial solo vive en este navegador de prueba.
        operator_token = os.environ.get('CARCOSA_ADMIN_TOKEN', '')
        if operator_token:
            await context.add_init_script(f"localStorage.setItem('carcosa_admin_token', {json.dumps(operator_token)})")
        page.set_default_timeout(8000)
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.on('request', lambda r: acts.append(r.post_data) if r.method == 'POST' and urlparse(r.url).path == '/act' else None)
        async def view():
            return await page.evaluate('HALI.app.state.view')
        async def legal():
            return await page.evaluate('HALI.app.state.legal')
        async def close_panel():
            if await page.locator('#rules-panel').is_visible():
                await page.click('#rules-close')
        async def point(rid):
            return await page.evaluate('''rid => {
                const c=HALI.roomCenter(rid), p=HALI.iso(c.lx,c.ly,c.floor), wc=HALI.worldCenter(), cam=HALI.camera;
                const x=innerWidth/2+cam.x+(p.x-wc.x)*cam.zoom;
                const y=innerHeight/2+cam.y+(p.y-wc.y)*cam.zoom;
                return {x,y,picked:HALI.pickRoom(x,y,innerWidth,innerHeight),hit:document.elementFromPoint(x,y)?.id};
            }''', rid)
        try:
            await page.goto(base+'/static/hali/')
            await page.fill('#new-seed','11')
            await page.select_option('#new-drawmode','FIXED')
            for pid in ['P1','P2','P3','P4']:
                await page.select_option('#seat-'+pid,'local')
            await page.click('#btn-create')
            await page.wait_for_function('HALI.app.state.live && HALI.app.state.view && HALI.app.state.legal.length')
            gid = await page.evaluate('HALI.app.state.live.gameId')
            start = await view()
            check(start['s']==0 and start['actor']=='P1', 'real engine game created through HALI UI')
            await page.wait_for_function("HALI.app.rules.store.state().status === 'ready'")
            check(await page.evaluate('HALI.app.rules.store.state().entries.length')==64, 'real GET /rulebook: 64 entries')
            boxes = await page.evaluate('''() => {
                const r=document.getElementById('btn-rules-room').getBoundingClientRect();
                const c=document.getElementById('btn-rules-card').getBoundingClientRect();
                const h=document.getElementById('hud-players').getBoundingClientRect();
                const o=(a,b)=>!(a.right<=b.left||b.right<=a.left||a.bottom<=b.top||b.bottom<=a.top);
                return {roomCard:o(r,c), cardHud:o(c,h), roomHud:o(r,h)};
            }''')
            check(not any(boxes.values()), 'context launchers do not overlap each other or the HUD: '+json.dumps(boxes))
            # A real pointer click must reach the role; no force=True bypass.
            await page.locator('#hud-players [data-rule-ref="role:SCOUT"]').click()
            check(await page.locator('#rules-panel').is_visible(), 'role chip reachable with an ordinary pointer click')
            detail = await page.inner_text('#rules-detail')
            check(all(t in detail.lower() for t in ['cuándo','condiciones','excepciones','engine/roles.py','pendiente de cotejo']), 'effect, timing, conditions, exceptions and source/physical distinction visible')
            await page.fill('#rules-search','brujula')
            await page.select_option('#rules-kind','object')
            check(await page.locator('#rules-results .rule-chip').count()==1, 'accent-insensitive search and object filter')
            await page.click('#rules-results .rule-chip')
            check('COMPASS' in await page.inner_text('#rules-detail'), 'search selects the exact catalog entry')
            await close_panel()
            # Select another player's inventory: not the active actor's facts.
            await page.locator('#hud-players [data-rule-ref="object:BLUNT"]').click()
            selected = await page.evaluate('HALI.app.rules.store.detail()')
            check(selected['context']['pid']=='P4' and selected['context']['role']=='BRAWLER', 'P4 inventory chip uses P4 context, not active P1')
            check(selected['availability']['state']=='unknown', 'no P1 legal actions attributed to P4')
            before = await view()
            check(before==start and not acts, 'catalog, search, role and object consultation send no POST /act and change no state')
            await close_panel()
            hidden_rid = next(r for r, sp in before['SP'].items() if not sp[1])
            coord=await point(hidden_rid)
            check(coord['picked']==hidden_rid and coord['hit']=='stage', 'room coordinate is picked by real canvas, no synthetic click handler')
            await page.keyboard.down('Shift')
            await page.mouse.click(coord['x'], coord['y'])
            await page.keyboard.up('Shift')
            status = await page.inner_text('#rules-status')
            check('oculta' in status.lower() and before['SP'][hidden_rid][0] not in status, 'Shift+click keeps unrevealed room identity hidden')
            check((await view())==before and not acts, 'Shift+click consults without moving or consuming actions')
            await close_panel()
            await page.mouse.click(coord['x'], coord['y'])
            await page.wait_for_function('HALI.app.state.view.s > 0')
            moved = await view()
            check(moved['P']['P1']['room']==hidden_rid and len(acts)==1, 'ordinary canvas click still performs the legal MOVE')
            await page.click('#btn-rules-room')
            check(moved['SP'][hidden_rid][0] in await page.inner_text('#rules-detail'), 'revealed special room consultable after real MOVE')
            await close_panel()
            await page.locator('#hud-players [data-rule-ref="role:SCOUT"]').click()
            selected_id = await page.evaluate('HALI.app.rules.store.state().selectedId')
            s0=(await view())['s']
            await page.locator('#action-bar .act-btn').filter(has_text='registrar').click()
            await page.wait_for_function('s => HALI.app.state.view.s > s', arg=s0)
            await page.wait_for_function('HALI.app.state.legal.length > 0')
            check(await page.locator('#rules-panel').is_visible() and await page.evaluate('HALI.app.rules.store.state().selectedId')==selected_id, 'real SEARCH updates context without closing or changing selection')
            check(await page.evaluate('HALI.app.rules.store.detail().context.step')==(await view())['s'], 'context uses latest engine step')
            # Real reveal panel/crónica: consult the actual drawn card. The ref is
            # derived from the engine id, not assumed (events/objects are typed).
            await close_panel()
            drawn = await page.evaluate('HALI.rules.refForCardId(HALI.app.state.revealedCard)')
            links = page.locator('#game-log-body [data-rule-ref="'+drawn+'"]')
            check(bool(drawn) and await links.count() > 0, 'real SEARCH produces a consultation link for the drawn card: '+str(drawn))
            await links.last.click()
            check(await page.locator('#rules-panel').is_visible(), 'actual revealed card opens catalog detail')
            desc = await page.inner_text('#card-desc')
            check(desc.strip()!='', 'reveal panel always renders the current card description')
            check('no se afirma ningún efecto' in desc or 'catálogo del servidor' in desc, 'reveal panel quotes the catalog, not the legacy text: '+desc[:60])
            check('Por total:' not in desc, 'no stale description from a previous card survives')
            check(not await page.locator('#game-log-body .log-card').count(), 'crónica does not repeat uncotejado legacy effects')
            # El mazo puede no sacar un presagio (el seed 11 saca un monstruo), así
            # que el camino del presagio se comprueba contra el catálogo vivo para
            # que no dependa de la suerte del mazo.
            omen_refs = await page.evaluate('''async () => {
                const cat = await (await fetch('/rulebook')).json();
                const out = {};
                for (const id of ['OMEN:ARAÑA','OMEN:DUENDE','OMEN:REINA_HELADA','OMEN:TUE_TUE']) {
                    const ref = HALI.rules.refForCardId(id);
                    const e = HALI.rules.resolveRef(ref, cat);
                    out[id] = e ? e.kind + '/' + e.id : 'null';
                }
                return out;
            }''')
            check(all(v.startswith('omen/OMEN_') for v in omen_refs.values()),
                  'presagio resuelve a la ficha del presagio, no al monstruo homónimo: '+json.dumps(omen_refs, ensure_ascii=False))
            check(len(omen_refs) == 4, 'catalog has the 4 omens')
            await page.fill('#rules-search','')
            await page.select_option('#rules-kind','')
            await page.locator('#rules-results .rule-chip').first.focus()
            await page.keyboard.press('ArrowDown')
            check(await page.evaluate("document.activeElement.matches('#rules-results .rule-chip')"), 'keyboard result navigation')
            await page.keyboard.press('Escape')
            check(not await page.locator('#rules-panel').is_visible() and await page.evaluate("document.activeElement.id==='btn-rules'"), 'Escape closes panel and restores launcher focus')
            # Save the actual played game and inspect its real replay.
            async with page.expect_response(lambda r: '/save/' in r.url and r.request.method=='POST'):
                await page.click('#btn-save')
            await page.click('#btn-games-refresh')
            await page.locator('#games-list li').filter(has_text=gid).click()
            await page.wait_for_function('!HALI.app.state.live && HALI.app.state.session && HALI.app.state.session.frames.length > 0')
            await page.click('#btn-rules')
            await page.fill('#rules-search','SCOUT')
            await page.click('#rules-results .rule-chip')
            check('actual' in (await page.inner_text('#rules-context')).lower() and await page.evaluate('HALI.app.rules.store.detail().availability.state')=='unknown', 'real saved replay: current catalog caveat and no fake /legal')
            # The same canvas gesture is useful in replay too, without live client.
            await close_panel()
            replay_view=await view()
            replay_room=next(iter(replay_view['SP']))
            coord=await point(replay_room)
            await page.keyboard.down('Shift')
            await page.mouse.click(coord['x'],coord['y'])
            await page.keyboard.up('Shift')
            check(await page.locator('#rules-panel').is_visible(), 'Shift+click consultation also works in real replay')
            await close_panel()
            # No fabricated success payload: intentionally abort catalog request.
            failure = await context.new_page()
            failure.on('pageerror',lambda e: errors.append(str(e)))
            await failure.route('**/rulebook',lambda r:r.abort('failed'))
            await failure.goto(base+'/static/hali/')
            await failure.click('#btn-rules')
            await failure.wait_for_function("HALI.app.rules.store.state().status==='error'")
            check(await failure.locator('#rules-status [data-state="network"]').count()==1 and not await failure.locator('#rules-detail .rule-name').count(), 'catalog load failure is explicit, with no stale rule')
            await failure.close()
            # Genuine spectator game (bots paused at creation).
            spectator=await context.new_page()
            spectator.on('pageerror',lambda e: errors.append(str(e)))
            await spectator.goto(base+'/static/hali/')
            await spectator.fill('#new-seed','11')
            await spectator.select_option('#new-drawmode','FIXED')
            await spectator.click('#btn-watch-bots')
            await spectator.wait_for_function("HALI.app.state.view && HALI.app.state.view._paused")
            await spectator.locator('#hud-players [data-rule-ref="role:SCOUT"]').click()
            check(await spectator.evaluate('HALI.app.rules.store.detail().availability.state')=='unknown','real spectator has no claimed actor /legal')
            await spectator.click('#btn-advance-step')
            await spectator.wait_for_function('HALI.app.state.view.s > 0')
            check(await spectator.locator('#rules-panel').is_visible() and await spectator.evaluate('HALI.app.rules.store.state().selectedId')=='SCOUT', 'real bot step preserves rule selection and updates context')
            await spectator.close()
            await page.set_viewport_size({'width':390,'height':844})
            await page.click('#btn-rules')
            check(await page.evaluate('document.documentElement.scrollWidth <= innerWidth'), 'mobile has no horizontal page overflow')
            check(await page.locator('#rules-panel').is_visible(), 'mobile panel visible')
        except Exception as exc:
            errors.append(type(exc).__name__+': '+str(exc))
            print('EXCEPTION', str(exc), flush=True)
            check(False,'harness finished all integration paths')
        check(not errors,'no unexpected JavaScript or harness errors')
        report={'base':base,'checks':results,'errors':errors,'act_requests':acts,'passed':sum(r['pass'] for r in results),'total':len(results),'source':'real server and engine; no injected catalog/state/legal'}
        evidence.parent.mkdir(parents=True,exist_ok=True)
        evidence.write_text(json.dumps(report,ensure_ascii=False,indent=2))
        await browser.close()
    assert all(r['pass'] for r in results), json.dumps(report,ensure_ascii=False)


if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('--base',default='http://127.0.0.1:8766')
    parser.add_argument('--evidence',required=True,type=Path)
    args=parser.parse_args()
    asyncio.run(run(args.base.rstrip('/'),args.evidence))
