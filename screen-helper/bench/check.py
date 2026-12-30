import json,sys,time,subprocess,copy
p=subprocess.Popen([sys.argv[1]],stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True)
def req(op,**kw):
 p.stdin.write(json.dumps(dict(op=op,**kw))+'\n');p.stdin.flush()
 r=json.loads(p.stdout.readline())
 return r
box=dict(role='AXCheckBox',title='Done',press=True,value='0')
def scene(*items):
 return dict(nodes={1:dict(children=list(range(2,len(items)+2))),**{i+2:x for i,x in enumerate(items)}})
def look(s):
 r=req('read',scene=s)
 assert 'rows'in r,r
 return r
def act(r,kind='check',text='1',**params):
 return req('act',token=r['token'],kind=kind,text=text,**params)
def facts():return req('stats')
def check(label,ok):
 assert ok,label
 print('PASS',label)
s=scene(box)
check('trust without prompt',req('trust')['trusted'] and facts()['prompts']==0)
check('permission absent',req('read',scene=dict(s,trusted=False)).get('error')=='no_accessibility')
r=look(s)['rows'][0]
check('one write',act(r)['status']=='changed' and facts()['writes']==1)
check('already set',act(r)['status']=='already' and facts()['writes']==1)
s['nodes'][9]=s['nodes'][1]
check('same title and geometry, different window',act(r,scene=dict(s,win=9)).get('error')=='stale')
check('ambiguous window number omitted','number' not in look(dict(s,numbers=[8,9])))
r=look(scene(dict(box,title='Done now')))['rows'][0]
check('name shortened',act(r,scene=s).get('error')=='changed' and facts()['writes']==1)
def ledger(word,el=3):
 return dict(nodes={1:dict(children=[2]),2:dict(role='AXRow',children=[4,el]),4:dict(role='AXStaticText',value=word),el:box})
r=look(ledger('Pay rent'))['rows'][-1]
check('inserted row',act(r,scene=ledger('Delete account',8)).get('error')=='stale' and facts()['writes']==1)
check('reused element',act(r,scene=ledger('Delete account')).get('error')=='changed' and facts()['writes']==1)
s=scene(box)
s['nodes'][1].update(role='AXTable',children=list(range(2,602)),visible=[601])
s['nodes'][601]=box
r=look(s)
check('600 rows, visible first',len(r['rows'])==1 and act(r['rows'][0])['status']=='changed')
field=dict(role='AXTextField',value='a'*101)
s=scene(dict(field,label='City',placeholder='Town'),dict(field,placeholder='Town'),dict(field,secure=True))
r=look(s)['rows']
check('title, placeholder, enabled, ellipsis',r[0]['name']=='City' and r[1]['name']=='Town' and r[0]['enabled'] and r[0]['value'].endswith('…'))
check('secure isolation',r[2]['secure'] and 'value' not in r[2] and act(r[0],'type','a'*80)['status']=='changed' and facts()['secretReads']==0)
check('nearest text',look(scene(dict(role='AXStaticText',value='Name'),field))['rows'][-1]['name']=='Name')
check('odd geometry',not look(scene(dict(box,box=[0,0,1e40,2])))['rows'])
s=dict(nodes={1:dict(children=[2,3]),2:dict(title='Home',children=[4]),3:dict(title='Work',children=[5]),4:box,5:box})
r=look(s)['rows']
check('depth first, headings attached',[v['near'] for v in r]==['Home','Work'])
check('stale after a new read',bool(look(scene(box))) and act(r[0]).get('error')=='stale' and facts()['held']==1)
check('disabled',act(look(scene(dict(box,enabled=False)))['rows'][0]).get('error')=='blocked')
check('reformatted',act(look(scene(dict(field,format='5.00')))['rows'][0],'type','5')['status']=='reformatted')
check('press and sheet',act(look(scene(dict(role='AXButton',title='Review',press=True,dialog=True)))['rows'][0],'click','').get('sheet')=='Review')
t=time.monotonic(); r=look(scene(*[dict(dead=True)]*30))
check('bounded missing replies',0<r['unanswered'] and time.monotonic()-t<1.6)
check('missing children',look(scene(dict(missing=True)))['unanswered']>0)
check('apps and open',req('apps')['apps'][0]['front'] and req('open',app='Trips')['status']=='opened')
s=scene(dict(box,ignore=True))
n=facts()['writes']
r=act(look(s)['rows'][0])
check('one slow press and no false confirmation',r['status']=='unchanged' and facts()['writes']==n+1)
def begin_act(r):
 p.stdin.write(json.dumps(dict(op='act',token=r['token'],kind='check',text='1'))+'\n');p.stdin.flush();time.sleep(.4)
begin_act(req('read')['rows'][0])
t=time.monotonic();p.stdin.write('{"op":"cancel"}\n');p.stdin.flush();r=json.loads(p.stdout.readline())
check('a Stop ends the wait for a result, and the next request is answered',r.get('error')=='cancelled' and time.monotonic()-t<.7 and facts()['writes']==n+2)
s=scene(dict(field,value='short'))
r=look(s)['rows'][0]
check('changed value',act(r,'type','new',expected='different').get('error')=='changed')
check('title alone may change',act(r,'type','new',scene=dict(s,title='Edited'))['status']=='changed')
s=scene(dict(box,box=[-750,900,20,20]))
check('offscreen clipped',not look(s)['rows'])
s['nodes'][2].update(role='AXGroup',children=[3])
s['nodes'][3]=box
check('offscreen group with a visible child',[x['role'] for x in look(s)['rows']]==['AXCheckBox'])
s=scene(dict(role='AXPopUpButton',value='A4',press=True))
check('selection',act(look(s)['rows'][0],'select','Letter')['status']=='changed')
s=scene(dict(box,secure=True))
r=look(s)
check('secure field never read',facts()['secretReads']==0 and 'value' not in r['rows'][0])
s=scene(dict(field,title='Inbox'))
r=look(s)['rows'][0]
check('field turned secure',act(r,'type','do not enter',scene=scene(dict(field,title='Inbox',secure=True))).get('error')=='changed' and facts()['secretReads']==0)
check('empty web content',look(scene(dict(role='AXWebArea')))['unanswered']>0)
s=scene(dict(box,slow=True))
n=facts()['writes']
first=act(look(s)['rows'][0])
second=act(req('read')['rows'][0])
check('a 1.6 second toggle pressed only once',first['status']=='unchanged' and second['status']=='already' and facts()['writes']==n+1)
quiet=scene(box)
def press(s,**kw):
 r=look(s)['rows'][0]; n=facts()['writes']; got=act(r,**kw)
 return got.get('error') or got['status'],facts()['writes']-n
check('a hand on the Mac stops the act before it',press(dict(quiet,hand=0))==('person',0))
check('a hand that comes through Screen Sharing does too',press(dict(quiet,remote=0))==('person',0))
check('told of it, the call goes on beside the hand',press(dict(quiet,remote=0),anyway=True)==('changed',1))
check('a hand in another app stops nothing',press(dict(quiet,remote=0,front=99))==('changed',1))
check('an owner who only watches stops nothing',press(quiet)==('changed',1) and press(dict(quiet,hand=3,remote=2.1))==('changed',1))
r=req('read',scene=dict(quiet,remote=0),begin=True)['rows'][0]
check('a hand from before the turn stops nothing',act(r).get('status')=='changed')
r=look(quiet)['rows'][0]
check('own events are not taken for a hand',[req('own').get('status') for _ in range(3)]==['sent']*3 and act(r).get('status')=='changed')
time.sleep(.03)
check('a hand after an own event is',act(look(dict(quiet,remote=0))['rows'][0]).get('error')=='person' and req('own').get('error')=='person')
trips=dict(pid=12,name='Trips',front=True); notes=dict(pid=31,name='Notes',bundle='com.example.notes')
check('no such app yet',req('read',app='Notes',scene=dict(quiet,apps=[trips])).get('error')=='missing')
check('an app opened later is found and listed',req('read',app='Notes',scene=dict(quiet,apps=[trips,notes])).get('pid')==31 and [a['name'] for a in req('apps')['apps']]==['Trips','Notes'])
check('and after a restart under its new process',req('read',app='Notes',scene=dict(quiet,apps=[trips,dict(notes,pid=32)])).get('pid')==32)
check('an app with no window on the screen is found, not listed',req('read',app='Notes',scene=dict(quiet,apps=[trips,dict(notes,behind=True)])).get('pid')==31 and len(req('apps')['apps'])==1)
check('an app missing for some milliseconds is asked again',req('read',app='com.example.notes',scene=dict(quiet,blink=5,apps=[trips,notes])).get('pid')==31 and len(req('apps',scene=dict(quiet,blink=5,apps=[trips,notes]))['apps'])==2)
r=act(look(scene(dict(field,value='',commits=True),field))['rows'][0],'type','LIS')
f=facts()
check('a typed text is taken by the app, and the field stays in hand',(r['status'],r.get('taken'),f['taken'],f['editing'])==('changed',True,{'2':'LIS'},2))
r=act(look(scene(dict(field,value='',commits=True)))['rows'][0],'type','LIS')
check('the only field of a window cannot be left, and that is said',(r['status'],r.get('taken'),facts()['taken'])==('changed',False,{}))
r=act(look(scene(dict(field,value='',commits=True,fixed=True),field))['rows'][0],'type','LIS')
check('a text the app was not seen to take says so',(r['status'],r.get('taken'),facts()['taken'])==('changed',False,{}))
check('a frozen app is not an app without a window',req('read',scene=dict(quiet,frozen=1)).get('error')=='silent')
r=look(quiet)['rows'][0]
check('an act on a frozen app is not done and says why',act(r,scene=dict(quiet,frozen=1)).get('error')=='silent')
check('an app without a window still is',req('read',scene=dict(quiet,closed=1)).get('error')=='no_window')
go=dict(role='AXButton',title='Go',press=True)
check('a press that keeps the app busy is not a window that went away',act(look(scene(dict(go,freezes=True)))['rows'][0],'click','')['status']=='unchanged')
check('a press that closes the window is',act(look(scene(dict(go,closes=True)))['rows'][0],'click','')['status']=='gone')
button=lambda kind:dict(role='AXButton',subrole=kind,press=True)
s=scene(dict(role='AXStaticText',value='Trip'),button('AXCloseButton'),button('AXMinimizeButton'),dict(button('AXZoomButton'),label='Trip'),dict(button('AXDecrementPage'),title='Earlier'))
check('window buttons have their own names, a given name stays',[x['name'] for x in look(s)['rows'][1:]]==['Close window','Minimize window','Zoom window','Earlier'])
popup=dict(role='AXPopUpButton',value='Letter',press=True,shut=True)
s=dict(nodes={1:dict(children=[2]),2:dict(role='AXWebArea',children=[3]),3:popup},chromium=True)
r=look(s)
check('a pop-up menu inside a page is said to be out of reach','hiddenPage' not in r and act(r['rows'][0],'select','A4').get('error')=='page_menu')
check('one outside a page is not',act(look(scene(popup))['rows'][0],'select','A4').get('error')=='option')
check('a page that macOS is not told about is said',look(dict(quiet,chromium=True)).get('hiddenPage') is True and 'hiddenPage' not in look(quiet))
item=lambda t:dict(role='AXMenuItem',title=t,press=True,box=[0,0,0,0])
bar=dict(nodes={1:dict(role='AXMenuBar',children=[2,3]),2:dict(role='AXMenuBarItem',title='File',press=True,children=[4]),3:dict(role='AXMenuBarItem',title='Share',press=True,children=[5]),
 4:dict(role='AXMenu',children=[6]),5:dict(role='AXMenu',children=[7]),6:item('Export'),7:item('Export')})
r=req('read',scene=bar,menu=True)
check('a closed menu lists its commands under its name',[(x['near'],x['name']) for x in r.get('rows',[]) if x['role']=='AXMenuItem']==[('File','Export'),('Share','Export')])
def rss():return int(subprocess.check_output(['ps','-o','rss=','-p',str(p.pid)]).strip())
peaks=[]
for i in range(1500):
 s=dict(nodes={1:dict(children=list(range(2+i*40,42+i*40))),**{j:box for j in range(2+i*40,42+i*40)}})
 assert len(look(s)['rows'])==40
 if i%250==249:peaks.append(rss())
print('RSS KiB each 250 reads',peaks)
check('bounded handles and footprint',facts()['held']==40 and peaks[-1]-peaks[0]<4096)
for i in range(200):
 s=dict(nodes={1:dict(children=[2+i*3,3+i*3,4+i*3]),**{j:dict(box) for j in range(2+i*3,5+i*3)}})
 got=act(look(s)['rows'][1])
 assert got['status']=='changed',got
check('200 looks and acts on changing handles hold one list and no more memory',facts()['held']==3 and rss()-peaks[-1]<2048)
begin_act(look(scene(dict(box,ignore=True)))['rows'][0])
t=time.monotonic();p.stdin.close();check('the end of its input ends the program, also in the middle of an act',p.wait(timeout=2)==0 and time.monotonic()-t<.7)
