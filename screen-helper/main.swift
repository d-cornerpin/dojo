import CoreGraphics
import Foundation

typealias Obj = [String:Any]
struct Fault:Error { let code:String; init(_ code:String){self.code=code} }
struct Window {
    let el:Element, app:String, title:String, pid:Int32
    var box:[Int]
    let sheet:String?, numbers:[Int]
}
struct Info {
    let role:String, subrole:String, title:String, label:String?, placeholder:String?
    var frame:CGRect
    let secure:Bool, enabled:Bool, editable:Bool, press:Bool
}
struct Control {
    let el:Element, info:Info, name:String, near:String, page:Bool, seen:CGRect   // seen: the part that shows in its window
    var state:String? { info.secure ? nil : value(el) }
    /** Where a hand presses it: the middle of the part that shows on a screen, or nowhere. */
    var place:[Int]? {
        displays().map{$0.intersection(seen)}.filter(usable).max{$0.width*$0.height<$1.width*$1.height}
            .map{ [$0.midX,$0.midY].map{Int($0.rounded(.down))} }
    }
    func render(_ token:Int)->Obj {
        var r:Obj=["token":token,"role":info.role,"name":cut(name,160),"near":cut(near,240),
                   "enabled":info.enabled,"press":info.press,"editable":info.editable,"secure":info.secure]
        if let place {r["at"]=place}
        if let v=state {r["value"]=cut(v,info.role=="AXStaticText" ? 240:80)}   // what a dialog asks is read whole
        return r
    }
}
func cut(_ s:String,_ limit:Int)->String { s.count>limit ? String(s.prefix(limit))+"…":s }
func usable(_ b:CGRect)->Bool {
    [b.minX,b.minY,b.width,b.height].allSatisfy{$0.isFinite && abs($0)<1e6} && b.width>=1 && b.height>=1
}
func ints(_ b:CGRect)->[Int] { [b.minX,b.minY,b.width,b.height].map { Int($0.rounded()) } }
var deadline=Double.infinity, nextCheck=0.0
var serial=0, unanswered=0, omitted=0, page=false   // page: the last scan came through a web page
var saved=[Int:Control](), window:Window?, menu=false, selected:String?
let lock=NSLock()
var stopped=false
func interrupted()->Bool { lock.lock();defer{lock.unlock()};return stopped }
/** Parts that macOS gives a kind and no name. */
private let parts=["AXCloseButton":"Close window","AXMinimizeButton":"Minimize window","AXZoomButton":"Zoom window","AXFullScreenButton":"Full screen",
    "AXIncrementPage":"Next page","AXDecrementPage":"Previous page"]
func scan(_ w:Window)->[Control] {
    var result=[Control](), visited=Set<Element>(), labels=[Element:String]()
    let until=min(deadline,ProcessInfo.processInfo.systemUptime+1.12)
    func walk(_ el:Element,_ group:String,_ clip:CGRect,_ depth:Int,_ inside:Bool) {
        if interrupted() || depth>64 || visited.count>=2500 || ProcessInfo.processInfo.systemUptime>until {omitted+=1;return}
        guard visited.insert(el).inserted, var info=attributes(el) else {return}
        if menu && !usable(info.frame) {info.frame=CGRect(x:w.box[0],y:w.box[1],width:w.box[2],height:w.box[3])}   // a closed menu has no place on the screen
        let role=info.role, b=info.frame
        let lists=["AXList","AXOutline","AXTable"]
        let container=lists.contains(role) || ["AXGroup","AXScrollArea","AXRow","AXWebArea","AXWindow","AXSheet","AXCell","AXSplitGroup","AXMenuBar","AXMenu","AXMenuBarItem","AXMenuItem"].contains(role)
        let valid=usable(b)
        if valid && !clip.intersects(b) && !container {return}
        let start=result.count
        if valid && clip.intersects(b) && (info.editable || info.press || info.secure || role=="AXStaticText") {
            let name=[info.title,parts[info.subrole] ?? "",info.label ?? "",info.placeholder ?? ""].first{!$0.isEmpty} ?? ""
            result.append(Control(el:el,info:info,name:name,near:group,page:inside,seen:clip.intersection(b)))
        }
        if role=="AXStaticText" && !info.secure { labels[el]=value(el) ?? info.title }
        if info.secure || info.editable || role=="AXStaticText" {return}
        let childClip=valid && (lists.contains(role) || ["AXScrollArea","AXWebArea"].contains(role)) ? clip.intersection(b):clip
        let kids=children(el,lists.contains(role)), web=role=="AXWebArea"
        page=page || web
        if kids.isEmpty && web {unanswered+=1}
        let parent=depth>0 && container && !info.title.isEmpty ? info.title:group
        for child in kids { walk(child,parent,childClip,depth+1,inside || web) }
        let section=result[start...]
        let texts=section.filter{$0.info.role=="AXStaticText"}
        if !texts.isEmpty {
            for i in section.indices where result[i].info.role != "AXStaticText" {
                let c=result[i]
                if ProcessInfo.processInfo.systemUptime>until {omitted+=1;break}
                if !c.near.isEmpty && role != "AXRow" && !c.name.isEmpty {continue}
                let words=texts.filter{role=="AXRow" || abs($0.info.frame.midY-c.info.frame.midY)<24}
                    .sorted{abs($0.info.frame.midX-c.info.frame.midX)<abs($1.info.frame.midX-c.info.frame.midX)}
                    .compactMap{labels[$0.el]}.filter{!$0.isEmpty}
                if !words.isEmpty {
                    result[i]=Control(el:c.el,info:c.info,name:c.name.isEmpty ? words[0]:c.name,
                         near:[c.near,words.joined(separator:" ")].filter{!$0.isEmpty}.joined(separator:" > "),page:c.page,seen:c.seen)
                }
            }
        }
    }
    walk(w.el,"",menu ? .infinite:CGRect(x:w.box[0],y:w.box[1],width:w.box[2],height:w.box[3]),0,false)
    return result
}

/** macOS now and then says for some milliseconds that a running program is not there: "no" counts after some 30 of them. */
func asked<T>(_ look:()->T?)->T? {
    for _ in 0..<8 {
        if let found=look() {return found}
        Thread.sleep(forTimeInterval:0.004)
    }
    return nil
}
/** Programs are looked up through the windows on every call: macOS keeps no fresh list of apps for a program without an app event loop. */
func appNamed(_ name:String)->Int32? {
    let list=owners(false)+owners(true)
    return list.first{$0.name==name}?.pid ?? asked{list.first{ o in program(o.pid).map{$0.localizedName==name || $0.bundleIdentifier==name} ?? false}?.pid}
}
func apps()->[Obj] {
    var seen=Set<Int32>()
    let front=focusedPid()
    return owners(false).filter{seen.insert($0.pid).inserted}.compactMap{ o in asked{program(o.pid)} }
        .map{["name":$0.localizedName ?? "","front":$0.processIdentifier==front,"scriptable":scriptable($0)]}
}
/** Who has the keyboard: the one answer to which app is in front. macOS gives the whole Mac's values one at a time only. */
func frontApp()->Element? {element(one(everything,"AXFocusedApplication"))}
func focusedPid()->Int32? {frontApp().flatMap(pidOf)}
func focusedRole()->String? {element(one(everything,"AXFocusedUIElement")).flatMap{props($0,["AXRole"])["AXRole"] as? String}}
func target(_ app:String?=selected,_ bar:Bool=menu)throws->Window {
    guard let app else {return try focus(nil,bar)}
    guard let pid=appNamed(app) else {throw Fault("missing")}
    return try focus(pid,bar)
}
func face(_ w:Window)->Obj {
    var r:Obj=["pid":w.pid,"title":w.title,"app":w.app,"frame":w.box]
    if w.numbers.count==1 {r["number"]=w.numbers[0]}
    return r
}

func read(_ q:Obj)throws->Obj {
    deadline=ProcessInfo.processInfo.systemUptime+1.12
    defer { deadline=Double.infinity }
    saved.removeAll(keepingCapacity:true);window=nil
    selected=q["app"] as? String;menu=q["menu"] as? Bool ?? false
    let w=try target()
    window=w
    let rows=scan(w).map{ c -> Obj in serial+=1;saved[serial]=c;return c.render(serial) }
    var reply=face(w).merging(["rows":rows,"unanswered":unanswered,"omitted":omitted]){$1}
    if let s=w.sheet {reply["sheet"]=s}
    if !page && omitted==0 && !menu && w.sheet==nil && hidesPages(w.pid) {reply["hiddenPage"]=true}
    return reply
}
/** As a hand does it: an app takes a text only from the field being edited, and many save it when the field is left.
    Only a step into another field leaves one; the focus comes back, so that a key pressed next goes to this field. */
func type(_ el:Element,_ text:String,_ other:Element?)throws->Bool {
    let editing=focusField(el)
    try apply(el,"type",text)
    guard editing,let other else {return false}
    let left=focusField(other)
    return focusField(el) && left
}
/** The controls that were set last, with their windows: `held` finds them again after any number of reads. */
var kept=[(token:Int,at:Window,c:Control)]()
/** What these controls hold now, whatever is in front. One that is gone, hidden or out of sight is not in the answer. */
func held(_ tokens:[Int])->Obj {
    deadline=ProcessInfo.processInfo.systemUptime+1.12
    defer { deadline=Double.infinity }
    let shown=shownWindows()
    var walks=[Element:[Control]]()
    return ["rows":kept.filter{tokens.contains($0.token)}.compactMap{ k->Obj? in
        if walks[k.at.el]==nil {
            var w=k.at
            let there=shown.first{w.numbers.contains($0.number)}
            if let there {w.box=ints(there.box)}
            walks[k.at.el]=there==nil && !w.numbers.isEmpty ? []:scan(w)
        }
        return walks[k.at.el]!.first{$0.el==k.c.el && $0.info.role==k.c.info.role && $0.name==k.c.name && !$0.info.secure}?.render(k.token)
    }]
}
/** What is wrong with a control that the walk of its window did not find. */
func lost(_ c:Control)->Fault { Fault(omitted==0 && attributes(c.el)?.role==c.info.role ? "unseen":"stale") }
func act(_ q:Obj)throws->Obj {
    guard let before=window,let kind=q["kind"] as? String else {throw Fault("stale")}
    // After a toggle without an observed result, let the next check sample past the previous deadline.
    if kind=="check" {
        let delay=nextCheck-ProcessInfo.processInfo.systemUptime
        if delay>0 {Thread.sleep(forTimeInterval:min(delay,0.2))}
    }
    let w=try target()
    guard w.el==before.el,w.pid==before.pid,w.sheet==before.sheet else {throw Fault("stale")}
    let all=scan(w)
    func now(_ token:Int)->Control? { saved[token].flatMap{ old in all.first{$0.el==old.el} } }
    if kind=="inspect" {   // several controls from one walk; a control that left the window is not in the answer
        let tokens=q["tokens"] as? [Int] ?? [], rows=tokens.compactMap{ t in now(t)?.render(t) }
        guard !rows.isEmpty else {throw tokens.first.flatMap{saved[$0]}.map(lost) ?? Fault("stale")}
        return ["rows":rows]
    }
    guard let token=q["token"] as? Int,let old=saved[token] else {throw Fault("stale")}
    guard let c=now(token) else {throw lost(old)}
    let prior=c.state
    guard c.info.secure==old.info.secure,c.info.role==old.info.role,c.name==old.name,c.near==old.near,c.info.frame==old.info.frame else {throw Fault("changed")}
    guard c.info.enabled else {throw Fault("blocked")}
    let text=q["text"] as? String ?? ""
    var reply:Obj=["acted":false,"status":"already"]
    if kind != "click" && prior==text {return reply}
    if kind=="type" && !c.info.editable || kind=="check" && !["AXCheckBox","AXRadioButton","AXSwitch"].contains(c.info.role) ||
       kind=="select" && !["AXPopUpButton","AXComboBox"].contains(c.info.role) ||
       (kind=="click" || kind=="check") && !c.info.press {throw Fault("unsupported")}
    if let expected=q["expected"] as? String, cut(prior ?? "",80) != expected {throw Fault("changed")}
    if interrupted(){throw Fault("cancelled")}
    if person(w){throw Fault("person")}
    let childCount=kind=="click" ? children(c.el,false).count:0
    reply=["acted":true,"status":"unchanged"]
    if kind != "click" {   // set again, a control has only its newest token
        kept.removeAll{$0.c.el==c.el}
        kept.append((token,w,c))
        if kept.count>100 {kept.removeFirst()}
    }
    if kind=="type" {
        let other=all.first{$0.el != c.el && $0.info.editable && $0.info.enabled && !$0.info.secure && $0.info.role != "AXComboBox"}
        reply["taken"]=try type(c.el,text,other?.el)
    } else {
        do {try apply(c.el,kind,text)} catch let f as Fault where f.code=="option" && c.page {throw Fault("page_menu")}
    }
    if c.info.secure {reply["status"]="sent";return reply}
    let begin=ProcessInfo.processInfo.systemUptime
    var last:String?, since=begin
    repeat {
        if interrupted() {throw Fault("cancelled")}
        let now=ProcessInfo.processInfo.systemUptime, silent=unanswered, next=try? target()
        if next==nil && unanswered>silent {   // busy with this act, not gone
            if now-begin>=1 {break}
            Thread.sleep(forTimeInterval:0.06);continue
        }
        guard let info=attributes(c.el),info.role==c.info.role,!info.secure else {reply["status"]="gone";return reply}
        if let next,next.sheet != w.sheet || next.el != w.el {
            reply["status"]="gone";reply["sheet"]=next.sheet;return reply
        }
        let v=c.state
        let count=kind=="click" ? children(c.el,false).count:0
        let state=(v ?? "")+"|"+String(count)
        if last != state {last=state;since=now}
        if now-since>=0.12 && (v != prior || count != childCount) {
            reply["status"]=v==text || kind=="click" ? "changed":"reformatted"
            if let v {reply["value"]=cut(v,80)}
            return reply
        }
        if now-begin >= (kind=="click" ? 1:1.5) {break}
        Thread.sleep(forTimeInterval:0.06)
    } while true
    if kind=="check" {nextCheck=ProcessInfo.processInfo.systemUptime+0.2}
    return reply
}

func handle(_ q:Obj)throws->Obj {
    unanswered=0;omitted=0;page=false;begun=false
    #if SIMULATED
    if let r=setup(q){return r}
    #endif
    let op=q["op"] as? String
    if op=="trust" {return ["trusted":trust(q["prompt"] as? Bool == true)]}
    if op=="apps" {return ["apps":apps()]}
    guard trust(false) else {throw Fault("no_accessibility")}
    beginRequest(q["begin"] as? Bool==true,op=="act" && q["kind"] as? String != "inspect" || op=="input")
    anyway=q["anyway"] as? Bool ?? false
    switch op {
    case "open": guard openApp(q["app"] as? String ?? "") else {throw Fault("missing")};return ["status":"opened"]
    case "read": return try read(q)
    case "window": return face(try target(q["app"] as? String,false))
    case "held": return held(q["tokens"] as? [Int] ?? [])
    case "act": return try act(q)
    case "input": return try input(q)
    case "release": releaseModifiers();return ["status":"released"]
    default: throw Fault("request")
    }
}

if CommandLine.arguments.contains("--version") { print("dojo-screen 1");exit(0) }
startAX()
_=owners(false)   // macOS says who is in front only to a program that has asked for the windows
let work=DispatchQueue(label:"dojo.screen")
while let line=readLine(){
    guard let q=autoreleasepool(invoking:{(try? JSONSerialization.jsonObject(with:Data(line.utf8))) as? Obj}) else {print("{\"error\":\"request\"}");fflush(stdout);continue}
    if q["op"] as? String=="cancel" { lock.lock();stopped=true;lock.unlock();continue }
    lock.lock();stopped=false;lock.unlock()
    work.async {
        autoreleasepool {
            var answer:Obj
            do {answer=try handle(q)} catch {
                let code=(error as? Fault)?.code ?? "failed"
                answer=["error":unanswered>0 && ["no_app","no_window","no_menu"].contains(code) ? "silent":code,"begun":begun]   // a window that did not answer is not a missing window
                if code=="front",let pid=focusedPid() {answer["front"]=owners(true).first{$0.pid==pid}?.name}
            }
            answer["id"]=q["id"]
            if let data=try? JSONSerialization.data(withJSONObject:answer) {FileHandle.standardOutput.write(data+Data([10]))}
        }
    }
}
lock.lock();stopped=true;lock.unlock()
work.sync {}
