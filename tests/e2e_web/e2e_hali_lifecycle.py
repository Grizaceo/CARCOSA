import argparse,asyncio,json
from pathlib import Path
from playwright.async_api import async_playwright
# BASE y OUT se reciben explícitamente por CLI (servidor de pruebas aislado).
async def run():
 results=[]
 async with async_playwright() as pw:
  b=await pw.chromium.launch(executable_path='/usr/bin/chromium',args=['--no-sandbox'],headless=True)
  p=await b.new_page(viewport={'width':1440,'height':1000})
  await p.goto(BASE+'/static/hali/')
  await p.fill('#new-seed','11'); await p.select_option('#new-drawmode','FIXED')
  await p.select_option('#new-bot-policy','RANDOM'); await p.click('#btn-watch-bots')
  await p.wait_for_function('HALI.app.state.view?._paused')
  for pid in ['P1','P2','P3','P4']: await p.select_option('#seat-'+pid,'local')
  await p.click('#btn-create'); await p.wait_for_function('HALI.app.state.legal.length>0')
  results.append({'check':'human game hides spectator controls','pass':not await p.locator('#spectator-controls').is_visible()})
  await p.locator('[data-rule-ref="role:SCOUT"]').first.click() if await p.locator('[data-rule-ref="role:SCOUT"]').count() else await p.click('#btn-rules')
  selected=await p.evaluate('HALI.app.rules.store.state().selectedId')
  old_fetches=[]
  gid=await p.evaluate('HALI.app.state.live.gameId')
  listener=lambda r:old_fetches.append(r.url) if '/state/' in r.url and gid not in r.url else None
  p.on('request',listener)
  await p.wait_for_timeout(3300)
  results.append({'check':'closed client does not poll old game','pass':not old_fetches,'requests':list(old_fetches)})
  p.remove_listener('request',listener)
  await p.reload()
  for pid in ['P1','P2','P3','P4']: await p.select_option('#seat-'+pid,'local')
  await p.fill('#new-seed','11'); await p.select_option('#new-drawmode','FIXED')
  await p.click('#btn-create'); await p.wait_for_function('HALI.app.state.legal.length>0')
  await p.locator('#hud-players [data-rule-ref]').first.click()
  selected=await p.evaluate('HALI.app.rules.store.state().selectedId')
  actors=[]
  for i in range(4):
   await p.wait_for_function('(pid)=>HALI.app.state.legal.length>0 && HALI.app.state.legalActor===pid',arg=['P1','P2','P3','P4'][i])
   print('seat',i,await p.inner_text('#action-bar'),flush=True)
   actors.append(await p.evaluate('HALI.app.state.view.actor'))
   s=await p.evaluate('HALI.app.state.view.s')
   await p.wait_for_timeout(250)
   await p.locator('#action-bar .act-btn').filter(has_text='terminar turno').click()
   await p.wait_for_function('(s)=>HALI.app.state.view.s>s && HALI.app.state.legal.length>0',arg=s)
  results.append({'check':'four human seats retain actions through round end','pass':actors==['P1','P2','P3','P4'] and await p.evaluate("HALI.app.state.view.actor==='P1' && HALI.app.state.view.r===2")})
  results.append({'check':'selected rule survives seat switches','pass':selected==await p.evaluate('HALI.app.rules.store.state().selectedId')})
  q=await b.new_page(); await q.goto(BASE+'/static/hali/')
  await q.route('**/state/*',lambda r:r.abort('failed'))
  await q.select_option('#new-bot-policy','RANDOM'); await q.click('#btn-watch-bots'); await q.wait_for_timeout(500)
  txt=await q.inner_text('#status-line')
  results.append({'check':'failed connection remains visible not success','pass':'No se pudo conectar' in txt,'status':txt})
  z=await b.new_page(); await z.goto(BASE+'/static/hali/')
  await z.route('**/legal/**',lambda r:r.abort('failed'))
  for pid in ['P1','P2','P3','P4']: await z.select_option('#seat-'+pid,'local')
  await z.click('#btn-create'); await z.wait_for_timeout(700)
  txt=await z.inner_text('#status-line')
  results.append({'check':'legal network failure visible to human','pass':'acciones legales' in txt,'status':txt})
  await b.close()
 print(json.dumps(results,ensure_ascii=False,indent=2))
 OUT.parent.mkdir(parents=True,exist_ok=True)
 OUT.write_text(json.dumps(results,ensure_ascii=False,indent=2))
 assert all(r['pass'] for r in results), results
if __name__=='__main__':
 parser=argparse.ArgumentParser()
 parser.add_argument('--base',required=True)
 parser.add_argument('--evidence',required=True,type=Path)
 args=parser.parse_args()
 BASE=args.base.rstrip('/')
 OUT=args.evidence
 asyncio.run(run())
