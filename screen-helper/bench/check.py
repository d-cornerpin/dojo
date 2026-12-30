import json,os,sys,tempfile,time,subprocess
p=subprocess.Popen([sys.argv[1]],stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True)
def req(op,**kw):
 p.stdin.write(json.dumps(dict(op=op,**kw))+'\n');p.stdin.flush()
 r=json.loads(p.stdout.readline())
 return r
box=dict(role='AXCheckBox',title='Done',press=True,value='0')
def scene(*items):
 return dict(nodes={1:dict(children=list(range(2,len(items)+2))),**{i+2:x for i,x in enumerate(items)}})
def look(s,**kw):
 r=req('read',scene=s,**kw)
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
check('a text to read is longer than the start of a field',[len(r['value']) for r in look(scene(dict(role='AXStaticText',value='q'*200),dict(field,value='q'*200)))['rows']]==[200,81])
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
pane=lambda b,area=[-700,300,400,200]:dict(nodes={1:dict(children=[2]),2:dict(role='AXScrollArea',box=area,children=[3]),3:dict(role='AXTextArea',title='Lines',press=True,box=b)})
def at(b,**kw):return look(dict(pane(b),**kw))['rows'][0].get('at')
check('a hand presses the middle of what shows: of a long text in its pane, of a control half below the window',(at([-700,-900,400,3000]),at([-740,580,100,40],nodes=scene(dict(box,box=[-740,580,100,40]))['nodes']))==([-500,400],[-690,590]))
check('of a window over two screens the larger part, and none off them',(at([-700,300,400,200],displays=[[-800,0,150,600],[-650,0,650,600]]),at([-700,300,400,200],displays=[[0,0,1000,800]]))==([-475,400],None))
r=look(pane([-700,300,400,20]))['rows'][0];n=facts()['writes'];out=pane([-700,900,400,20])
check('a control scrolled out of view is said to be so, and one that is gone to be gone',[req('act',token=r['token'],tokens=[r['token']],kind=k,scene=x).get('error') for k in ('inspect','click') for x in (out,scene(box))]==['unseen','stale']*2 and facts()['writes']==n)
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
def sends(scene,**kw):
 answer=req('input',scene=scene,**kw);f=facts()
 return answer.get('error') or answer['status'],f['posted'],f['modifiers']
def press(s,app=None,**kw):
 r=look(s,**({'app':app} if app else {}))['rows'][0]; n=facts()['writes']; got=act(r,**kw)
 return got.get('error') or got['status'],facts()['writes']-n
check('a hand on the Mac stops the act before it',press(dict(quiet,hand=0))==('person',0))
check('so does a hand that only moves the pointer',press(dict(quiet,moving=.3))==('person',0) and sends(quiet,key='tab')[0]=='sent' and time.sleep(2.1) is None and sends(dict(quiet,moving=.04),key='tab')[:2]==('person',[]))
check('a viewer that connects or leaves is no hand, before an act, a key or in a text',press(quiet)==('changed',1) and [press(dict(quiet,viewer=0)),sends(dict(quiet,viewer=0),key='tab')[0],sends(dict(quiet,viewer=0.5),text='x'*90)[0]]==[('changed',1),'sent','sent'])
check('told of it, the call goes on beside the hand',press(dict(quiet,hand=0),anyway=True)==('changed',1))
check('a hand in another app stops nothing',press(dict(quiet,hand=0,front=99),app='Trips')==('changed',1))
check('an owner who only watches stops nothing',press(quiet)==('changed',1) and press(dict(quiet,hand=2.1))==('changed',1))
r=req('read',scene=dict(quiet,hand=0),begin=True)['rows'][0]
check('a hand from before the turn stops nothing',act(r).get('status')=='changed')
check('a turn that opens with an act looks back one second',[(req('input',scene=dict(quiet,**w),key='tab',begin=True).get('error'),len(facts()['posted'])) for w in (dict(moving=.3),dict(hand=0.5),dict(hand=1.5),dict(viewer=0.1))]==[('person',0)]*2+[(None,1)]*2)
def pressed(k,**scene):return sends(dict(quiet,**scene),key=k)
r=look(quiet)['rows'][0]
check('own events are not taken for a hand',[req('input',key='tab').get('status') for _ in range(3)]==['sent']*3 and act(r).get('status')=='changed')
check('nor when macOS counts them only after the next call has begun',[(req('input',scene=quiet,x=5.0,y=5.0,clicks=1)['status'],time.sleep(wait),req('input',text='x'*600).get('status'))[::2] for wait in (.05,.25,.4)]==[('sent','sent')]*3)
check('nor on a slower Mac, that counts once a second',(req('input',scene=dict(quiet,beat=1.0),x=5.0,y=5.0,clicks=1)['status'],time.sleep(.8),req('input',text='x'*600).get('status'))[::2]==('sent','sent'))
check('a hand after an own event is',req('input',scene=dict(quiet,joins=1),key='tab').get('status')=='sent' and time.sleep(.5) is None and req('input',key='tab').get('error')=='person')
check('a click moves there first, left of the main display too',sends(quiet,x=-456.0,y=5.0,clicks=1)==('sent',['move -456,5','left 1'],0))
check('a right click is a right click',sends(quiet,x=1.0,y=2.0,clicks=1,right=True)[1]==['move 1,2','right 1'])
check('double, triple and none',[sends(quiet,x=1.0,y=2.0,clicks=n)[1][1:] for n in (2,3,0)]==[['left 1','left 2'],['left 1','left 2','left 3'],[]])
check('the wheel turns at the place asked for, also after a click elsewhere, or where the pointer is',[sends(quiet,**at)[1][-1] for at in (dict(x=1.0,y=2.0,lines=-5),dict(x=9.0,y=9.0,clicks=1),dict(x=3.0,y=4.0,lines=2),dict(lines=-5))]==['scroll -5 at 1,2','left 1','scroll 2 at 3,4','scroll -5 at 3,4'])
long='Zoë 🚲 '*60
r,out,_=sends(quiet,text=long,key='cmd+s')
check('a long text goes whole and in order, then the key',''.join(x[5:] for x in out[:-1])==long and out[-1]=='key 1 1048576' and all(len(x[5:].encode('utf-16-le'))//2<=20 for x in out[:-1]))
check('names, signs and places of keys',[pressed(k)[1] for k in ['shift+arrow-left','space',' ','return','page-up','f12','`',',']]==[['key %s'%k] for k in ['123 131072','49 0','49 0','36 0','116 0','111 0','50 0','43 0']])
german=['asdfhgyxcv\x01bqwerzt123465\x0197ß80+ouüip\rljäkö#,-nm.\t <','ASDFHGYXCV°BQWERZT!"§$&%\x01)/?(=*OUÜIP\rLJÄKÖ'+"';_NM:\t >"]
russian,french,dvorak=[['фыварпячсм>ийцукне123465=97-80ъщгхшз\rдоэлжёб/тью\t ]','ФЫВАРПЯЧСМ<ИЙЦУКНЕ!"№%,:+(._;)ЪЩГХШЗ\rДОЭЛЖЁБ?ТЬЮ\t [',"asdfhgzxcv§bqweryt123465=97-80]ou[ip\rlj'k;\\,/nm.\t `"],
 ['qsdfhgwxcv@bazeryt&é"\'§(-çè)!à$ou\x01ip\rljùkm\x01;=n,:\t <','QSDFHGWXCV#BAZERYT123465_97°80*OU\x01IP\rLJ%KM£.+N?/\t >','qsdfhgwxcv@bazeryt&é"\'§(-çè)!à$ou\x01ip\rljùkm\x01;=n,:\t <'],
 ["aoeudi;qjk§x',.pfy123465]97[80=rg/cl\rnh-ts\\wzbmv\t `",'AOEUDI:QJK±X"<>PFY!@#$^%}(&{*)+RG?CL\rNH_TS|WZBMV\t ~',"asdfhgzxcv§bqweryt123465=97-80]ou[ip\rlj'k;\\,/nm.\t `"]]
keys=lambda ks,**kw:[pressed(k,**kw)[1] for k in ks]
check('a letter is looked up in the layout in use',keys(['cmd+z','cmd+a'],layout=german)==[['key 16 1048576'],['key 0 1048576']])
check('and with Command or Control as that layout gives it then, also where it has no Latin letters',(keys(['cmd+z','cmd+shift+z','ctrl+c','cmd+1'],layout=russian),keys(['cmd+c','ctrl+c'],layout=dvorak))==([['key 6 1048576'],['key 6 1179648'],['key 8 262144'],['key 18 1048576']],[['key 8 1048576'],['key 34 262144']]))
check('a digit that needs Shift is no other shortcut: the key of the number pad, or the one that Shift was asked for',keys(['cmd+a','cmd+3','cmd+shift+3','3'],layout=french)==[['key 12 1048576'],['key 85 1048576'],['key 20 1179648'],['key 85 0']])
check('a sign that needs Shift is sent with it',[pressed(k)[1:] for k in ['_','cmd+?','cmd+shift+?','+','cmd++']]==[(['key %s'%k],0) for k in ['27 131072','44 1179648','44 1179648','24 131072','24 1179648']])
check('on another layout with the key it has there',keys(['?','_','cmd++'],layout=german)==[['key 27 131072'],['key 44 131072'],['key 30 1048576']])
check('a sign the layout does not have is no key, never the one in its US place',[pressed(k,layout=german)[:2] for k in ['[','cmd+[','~']]+[pressed(k,layout=russian)[:2] for k in ['a','option+a']]==[('key',[])]*5)
check('the keys of the number pad and past f12',[pressed(k)[1] for k in ['cmd+num-plus','num-enter','cmd+f13']]==[['key 69 1048576'],['key 76 0'],['key 105 1048576']])
media=['volume-up','volume-down','brightness-up','brightness-down','mute','play-pause','play-next','play-previous','keys-light-up','keys-light-down','keys-light-toggle']
for k,n in zip(media,[0,1,2,3,7,16,17,18,21,22,23]):
 check(k+', alone and in a combination that is up again',[pressed(c+k)[1:] for c in ['','shift+option+']]==[(['media %d 0'%n],0),(['media %d 655360'%n],0)])
two=dict(quiet,apps=[dict(pid=12,name='Trips',front=True),dict(pid=31,name='Notes'),dict(pid=99,name='Mail')])
check('keys for an app wait until it is in front',(sends(dict(two,comes=4),app='Notes',text='x',key='cmd+s'),facts()['opened'])==(('sent',['text x','key 1 1048576'],0),['Notes']))
check('an app that is in front already is not opened again',(sends(two,app='Trips',key='tab')[0],facts()['opened'])==('sent',[]))
def front(scene,**kw):
 r=req('input',scene=scene,**kw);return r.get('error'),r.get('front'),r.get('begun'),facts()['posted']
check('an app that does not come to the front gets no key, and the one in front is named',front(two,app='Notes',key='cmd+s')==('front','Trips',False,[]))
check('nor one that is not there',front(two,app='Nowhere',text='x')==('front','Trips',False,[]))
check('another app that comes in front stops a text part way',front(dict(two,leaves=1),app='Trips',text='x'*90)==('front','Mail',True,['text '+'x'*18]))
check('and so does nobody in front',front(dict(two,leaves=1,nobody=1),app='Trips',text='x'*90)==('front',None,True,['text '+'x'*18]))
check('the window of a picture is named with its number and place, and the list stays good',(lambda r:({k:v for k,v in req('window').items() if k!='id'},act(r).get('status')))(look(quiet)['rows'][0])==(dict(pid=12,title='Trip',app='Trips',frame=[-800,0,800,600],number=7),'changed'))
check('the window of an app by its name; none and an unknown app are said',(req('window',app='Notes',scene=two).get('pid'),req('window',app='Nots').get('error'),req('window',scene=dict(quiet,closed=1)).get('error'))==(31,'missing','no_window'))
check('two windows at one place have no number','number' not in req('window',scene=dict(quiet,numbers=[7,8])))
at=dict(app='Trips',window=7,frame=[-800,0,800,600],x=-400.0,y=300.0,clicks=1)
pic=lambda *shown,**kw:sends(dict(two,shown=[list(w) for w in shown],**kw.pop('world',{})),**dict(at,**kw))
trip=(7,0,-800,0,800,600);done=('sent',['move -400,300','left 1'],0)
check('a place in a picture is pressed, on a display left of the main one too',pic(trip)==done)
check('a window that moved, changed its size or closed: nothing is sent',[pic(*w) for w in [[(7,0,-790,0,800,600)],[(7,0,-800,0,800,580)],[]]]==[('moved',[],0)]*3)
check('another window over the place: nothing is sent; one beside it does not matter',(pic((9,0,-500,200,200,200),trip),pic((9,3,-500,200,200,200),trip),pic((9,0,-800,0,100,100),trip))==(('covered',[],0),('covered',[],0),done))
check('a window that needs a moment to come to the front gets it',pic((9,0,-500,200,200,200),trip,world=dict(leaving=5))==done)
check('the Dock and the menu bar, as wide as the screen, do not count',pic((9,20,-800,0,1800,800),(8,24,-800,0,800,24),trip)==done)
dock=(9,20,-800,0,1800,800,5)
check('but where macOS finds the Dock at the place, nothing is sent: not for a picture nor a control; a bare point goes there',(pic(dock,trip,world=dict(lies=5)),[sends(dict(two,shown=[dock,trip],lies=5),x=-400.0,y=300.0,clicks=1,**kw)[0] for kw in (dict(control=True),{})])==(('covered',[],0),['covered','sent']))
half=(7,0,-1200,0,800,600);cut=dict(frame=[-1200,0,800,600])
check('a window partly off the screen: its places on the screen are pressed, the others are not',(pic(half,x=-700.0,**cut),pic(half,x=-1000.0,**cut))==(('sent',['move -700,300','left 1'],0),('off_screen',[],0)))
check('a window over two displays has places on both',(pic((7,0,-300,0,800,600),frame=[-300,0,800,600],x=-100.0)[0],pic((7,0,-300,0,800,600),frame=[-300,0,800,600],x=200.0)[0])==('sent','sent'))
check('a click at a point of the screen asks for no window',sends(dict(quiet,shown=[]),x=5000.0,y=5.0,clicks=1)[0]=='sent')
check('without an app the window of the one in front is read, and with nobody in front that is said',(req('read',scene=dict(two,front=31)).get('pid'),req('read',scene=dict(two,front=0)).get('error'))==(31,'no_app'))
check('the list of apps marks the one that has the keyboard',[a['front'] for a in req('apps',scene=dict(two,front=31))['apps']]==[False,True,False])
check('the element that has the keyboard is named',req('input',scene=two,key='tab').get('focus')=='AXTextField')
check('without an app the keys go to the one in front',sends(dict(two,front=99),key='tab')[0]=='sent')
time.sleep(.03)
check('a hand on the Mac stops the switch too',(req('input',scene=dict(two,comes=0,hand=0),app='Notes',key='tab').get('error'),facts()['opened'])==('person',[]))
check('an unknown key sends nothing, the text before it neither',all(sends(quiet,text='x',key=k)==('key',[],0) for k in ['é','nonsense','hyper+a','cmd+','cmd+shift','']))
signs=['cmd','ctrl','option','shift']
combos=['+'.join(m for i,m in enumerate(signs) if n>>i&1) for n in range(1,16)]
check('every combination of modifiers is up again after its key',all((lambda r:r[0]=='sent' and len(r[1])==1 and r[1][0]!='key 40 0' and r[2]==0)(pressed(c+'+k')) for c in combos))
check('also when the key itself could not be sent',pressed('cmd+shift+z',noEvent=1)[::2]==('event',0))
p.stdin.write(json.dumps(dict(op='input',scene=dict(quiet,slowKeys=1),text='x',key='cmd+shift+z'))+'\n');p.stdin.flush();time.sleep(.2)
p.stdin.write('{"op":"cancel"}\n');p.stdin.flush();p.stdout.readline();f=facts()
check('and after a Stop in the middle of it',(f['posted'],f['modifiers'])==(['text x','key 6 1179648'],0))
p.stdin.write(json.dumps(dict(op='input',scene=quiet,text='x'*1800,key='cmd+s'))+'\n');p.stdin.flush();time.sleep(.2)
p.stdin.write('{"op":"cancel"}\n');p.stdin.flush();r=json.loads(p.stdout.readline());f=facts()
check('a Stop in the middle of a text ends it there, and no key follows',(r.get('error'),r.get('begun'))==('cancelled',True) and 0<len(f['posted'])<50 and all(x[:4]=='text' for x in f['posted']))
keyboard=tempfile.mktemp();down=lambda:int(open(keyboard).read())
q=subprocess.Popen([sys.argv[1]],stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True)
q.stdin.write(json.dumps(dict(op='input',scene=dict(quiet,slowKeys=1,keyboard=keyboard),key='cmd+shift+z'))+'\n');q.stdin.flush();time.sleep(.25)
q.kill();q.wait();left=down()
r=look(dict(quiet,keyboard=keyboard,hand=0))['rows'][0]
check('killed in the middle of it, the next program lets go',left!=0 and req('release')['status']=='released' and down()==0)
check('and does not take that for a hand',act(r).get('status')=='changed')
q=subprocess.Popen([sys.argv[1]],stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True)
q.stdin.write(json.dumps(dict(op='input',scene=dict(quiet,slowKeys=1,keyboard=keyboard),key='cmd+shift+z'))+'\n');q.stdin.flush();time.sleep(.1);left=down();q.stdin.close()
check('the end of its input in the middle of it leaves nothing down either',left!=0 and q.wait(timeout=2)==0 and down()==0)
os.unlink(keyboard)
r=req('input',scene=dict(quiet,joins=2),text='x'*900)
check('a hand in the middle of a text stops it as soon as macOS counts it, and that is said',(r.get('error'),r.get('begun'),2<=len(facts()['posted'])<20)==('person',True,True))
check('at every place of a long text: his key is not hidden by the next one of this program',[(lambda r:(r.get('error'),n<=len(facts()['posted'])<n+20))(req('input',scene=dict(quiet,joins=n),text='x'*900)) for n in range(1,20)]==[('person',True)]*19)
check('one click or one turn of the wheel by a hand, and nothing more, stops it too',[req('input',scene=dict(quiet,joins=9,by=k),text='x'*900).get('error') for k in (1,3,25,22)]==['person']*4)
check('a hand before it stops all of it',(lambda r:(r.get('error'),r.get('begun'),facts()['posted']))(req('input',scene=dict(quiet,hand=0,front=99),text='x'))==('person',False,[]))
check('told of it, the text goes on beside the hand',sends(dict(quiet,joins=0),text='x'*90,anyway=True)[0]=='sent')
check('without the permission nothing is sent',sends(dict(quiet,trusted=False),key='cmd+k')==('no_accessibility',[],0))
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
def inspect(rows,**params):
 return req('act',kind='inspect',tokens=[r['token'] for r in rows],**params)
s=scene(dict(field,title='From',value=''),dict(field,title='To',value=''),dict(field,title='Day',value=''))
r=look(s)['rows'];walks=facts()['electron']
got=inspect(r)
check('a whole form is looked at with one look at its window',[x['token'] for x in got['rows']]==[x['token'] for x in r] and facts()['electron']==walks+1)
s['nodes'][1]['children']=[2,4];s['nodes'].pop(3)
check('a control that left the window is left out of it',[x['name'] for x in inspect(r,scene=s)['rows']]==['From','Day'] and inspect(r[1:2]).get('error')=='stale')
for label,change in [('another window in front',dict(win=9)),('a sheet over it',dict(sheet='Review')),('the window closed',dict(closed=1))]:
 s=scene(dict(field,title='From',value=''),dict(field,title='To',value=''));r=look(s)['rows'];n=facts()['writes']
 first=act(r[0],'type','LIS')['status']
 got=act(r[1],'type','OPO',scene=dict(s,**change)).get('error')
 check(label+' between two fields: the second is not written',first=='changed' and got in ('stale','no_window') and facts()['writes']==n+1 and inspect(r).get('error')==got)
def held(rows,**kw):return [(x['name'],x.get('value','')) for x in req('held',tokens=[r['token'] for r in rows],**kw)['rows']]
s=scene(dict(field,title='From',value=''),dict(field,title='To',value=''),dict(box,title='News',value='1'));r=look(s)['rows']
act(r[0],'type','LIS');act(r[1],'type','OPO');act(r[2],'check','0')
s['nodes'][2]['value']='';s['nodes'][3]['value']='OPO';s['nodes'][4]['value']='0'
look(s);walks=facts()['writes']
check('controls that were set are found again after a new list, whatever is in front',held(r,scene=dict(s,win=9,front=99))==[('From',''),('To','OPO'),('News','0')] and facts()['writes']==walks)
check('one that was not set is not kept',held(look(s)['rows'])==[])
check('a closed, hidden or frozen window answers nothing',[held(r,scene=dict(s,**w)) for w in [dict(closed=1),dict(shown=[]),dict(frozen=1)]]==[[]]*3)
check('a window that moved is still read',len(held(r,scene=dict(s,nodes={k:dict(v,box=[100,100,100,22]) if k in (2,3,4) else v for k,v in s['nodes'].items()},shown=[[7,0,50,0,800,600]])))==3)
s['nodes'][3]['title']='Cc';check('another control under the same handle is not that one',[n for n,_ in held(r,scene=s)]==['From','News'])
s['nodes'][2]['secure']=True;n=facts()['secretReads'];check('one that turned secure is not read',[x for x,_ in held(r,scene=s)]==['News'] and facts()['secretReads']==n)
del s['nodes'][2]['secure'];again=look(s)['rows'];act(again[0],'type','FAO')
check('set again, a control answers only for its newest token',(held(r[:1]),held(again[:1]))==([],[('From','FAO')]))
r=look(scene(dict(field,title='To',value='')))['rows'][0];n=facts()['writes']
check('a field that moved is not written',act(r,'type','OPO',scene=scene(dict(field,title='To',value='',box=[-740,140,100,22]))).get('error')=='changed' and facts()['writes']==n)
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
