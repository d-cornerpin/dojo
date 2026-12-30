import CoreGraphics
import Foundation
typealias Element = Int
var world: Obj = [:], writes = 0, secretReads = 0, electron = 0, prompts = 0
func node(_ n:Int) -> Obj { (world["nodes"] as? [String:Obj])?[String(n)] ?? [:] }
func trust(_ ask:Bool) -> Bool { if ask {prompts += 1}; return world["trusted"] as? Bool ?? true }
// The programs of the scene, front first. "behind" has no window on the screen. "blink": macOS denies any program that many times.
struct Program { let processIdentifier:Int32, localizedName:String?, bundleIdentifier:String? }
var blink=0
func programs()->[Obj] { world["apps"] as? [Obj] ?? [["pid":Int32(12),"name":"Trips","front":true]] }
func owners(_ all:Bool)->[(pid:Int32,name:String)] {
    known=true
    return programs().filter{all || $0["behind"]==nil}.map{($0["pid"] as! Int32,$0["name"] as! String)}
}
func pidAt(_ p:CGPoint)->Int32? { world["lies"] as? Int32 ?? 12 }
func program(_ pid:Int32)->Program? {
    if blink>0 {blink-=1;return nil}
    return programs().first{$0["pid"] as? Int32==pid}.map{Program(processIdentifier:pid,localizedName:$0["name"] as? String,bundleIdentifier:$0["bundle"] as? String)}
}
func scriptable(_ app:Program)->Bool { false }
func hidesPages(_ pid:Int32)->Bool { world["chromium"] != nil }
/** "comes": how many looks an opened app takes to be in front; without it, it never is. */
var opened=[String](), coming:(Int32,Int)?
func openApp(_ name:String)->Bool {
    opened.append(name)
    if let pid=appNamed(name) {coming=(world["comes"] as? Int).map{(pid,$0)};return true}
    return name == "Trips"
}
func focus(_ program:Int32?,_ menu:Bool)throws->Window {
    electron += 1
    guard let pid=program ?? focusedPid() else {throw Fault("no_app")}
    if world["frozen"] != nil { unanswered += 1; throw Fault("no_window") }
    if world["closed"] != nil { throw Fault("no_window") }
    let win = world["win"] as? Int ?? 1
    return Window(el:win,app:"Trips",title:world["title"] as? String ?? "Trip",pid:pid,box:[-800,0,800,600],
        sheet:world["sheet"] as? String, numbers:world["numbers"] as? [Int] ?? [7])
}
// "shown": the windows on the screen, front first, as [number, layer, x, y, width, height, and pid if not 12]; the first one leaves after "leaving" looks.
// "displays": the places of the screens.
func shownWindows()->[(number:Int,pid:Int32,box:CGRect,layer:Int)] {
    if let n=world["leaving"] as? Int {world["leaving"]=n>0 ? n-1:nil;if n==0 {world["shown"]=Array((world["shown"] as! [[Double]]).dropFirst())}}
    return (world["shown"] as? [[Double]] ?? [[7,0,-800,0,800,600]]).map{(Int($0[0]),$0.count>6 ? Int32($0[6]):12,CGRect(x:$0[2],y:$0[3],width:$0[4],height:$0[5]),Int($0[1]))}
}
func displays()->[CGRect] {
    (world["displays"] as? [[Double]] ?? [[-800,0,800,600],[0,0,1000,800]]).map{CGRect(x:$0[0],y:$0[1],width:$0[2],height:$0[3])}
}
func attributes(_ el:Element) -> Info? {
    let n = node(el)
    if world["frozen"] != nil { unanswered += 1; return nil }
    if world["closed"] != nil { return nil }
    if n["dead"] != nil { unanswered += 1; Thread.sleep(forTimeInterval:0.1); return nil }
    let r = n["role"] as? String ?? "AXGroup"
    let secure = n["secure"] != nil
    let rect = n["box"] as? [Double] ?? [-740,100,100,22]
    let frame = rect.count == 4 ? CGRect(x:rect[0],y:rect[1],width:rect[2],height:rect[3]) : .null
    return Info(role:r,subrole:n["subrole"] as? String ?? "",title:n["title"] as? String ?? "",label:n["label"] as? String,placeholder:n["placeholder"] as? String,
        frame:frame,secure:secure,enabled:n["enabled"] as? Bool ?? true,editable:r=="AXTextField",press:n["press"] != nil)
}
func children(_ el:Element,_ visible:Bool)->[Element] {
    let n=node(el)
    if n["missing"] != nil { unanswered += 1 }
    return (visible ? n["visible"] as? [Int]:nil) ?? n["children"] as? [Int] ?? []
}
var pending:(Int,Double)?
func value(_ el:Element)->String? {
    if let (n,at)=pending,n==el && ProcessInfo.processInfo.systemUptime>=at {
        var nodes=world["nodes"] as! [String:Obj]
        nodes[String(n)]?["value"]="1"
        world["nodes"]=nodes
        pending=nil
    }
    if node(el)["secure"] != nil { secretReads += 1 }
    return node(el)["value"] as? String
}
// "commits" is a field as AppKit makes it: the app hears of a text only while the field is edited, and saves it when it is left.
var editing:Int?, heard:String?, taken=[String:String]()
func focusField(_ el:Element)->Bool {
    if node(el)["fixed"] != nil { return false }
    if editing != el, let old=editing, let text=heard { taken[String(old)]=text;heard=nil }
    editing=el
    return true
}
func apply(_ el:Element,_ kind:String,_ text:String) throws {
    if node(el)["commits"] != nil && editing==el { heard=text }
    writes += 1
    var nodes=world["nodes"] as! [String:Obj]
    var n=node(el)
    if n["shut"] != nil { throw Fault("option") }
    if n["slow"] != nil { pending=(el,ProcessInfo.processInfo.systemUptime+1.6);return }
    if n["ignore"] == nil {
        n["value"]=n["format"] as? String ?? (kind=="check" ? (value(el)=="1" ? "0":"1"):text)
        nodes[String(el)]=n; world["nodes"]=nodes
    }
    if n["dialog"] != nil {world["sheet"]="Review"}
    if n["freezes"] != nil {world["frozen"]=true}
    if n["closes"] != nil {world["closed"]=true}
}
func startAX() {}
// The events the session has seen, of each kind: how many, and when the last. An event of this program counts too. "hand": a key so many
// seconds ago; "viewer": what Screen Sharing sends by itself when a viewer connects; "moving": a hand that has moved the pointer for so many
// seconds and goes on; "joins": one event of a hand, a key or the kind "by" names, right after that many events of this program.
var seen=[CGEventType:(n:Int,last:Double)](), moving=0.0
func now()->Double { ProcessInfo.processInfo.systemUptime }
func event(_ k:CGEventType,_ n:Int=1,ago:Double=0) { let was=seen[k] ?? (0,-.infinity);seen[k]=(was.n+n,max(was.last,now()-ago)) }
func moves() { if moving>0 {let n=Int((now()-moving)/0.015);if n>0 {event(.mouseMoved,n);moving += Double(n)*0.015}} }
// macOS brings what it tells of them, counts and times, up to date only twice a second, or every "beat" seconds, for the events of this program too.
var shown=seen, told=0.0
func tells(_ kinds:[CGEventType])->[(n:Int,last:Double)] {
    moves()
    if now()-told>=(world["beat"] as? Double ?? 0.5) {shown=seen;told=now()}
    return kinds.compactMap{shown[$0]}
}
func eventsSeen(_ kinds:[CGEventType])->Int { tells(kinds).reduce(0){$0+$1.n} }
func sinceInput(_ kinds:[CGEventType])->Double { now()-(tells(kinds).map{$0.last}.max() ?? -.infinity) }
// As macOS answers for the whole Mac: never several values in one call, and nothing to a program that has not asked for the windows.
// The app of a program is its pid and 1000; the element with the keyboard is a text field. "front" 0: nobody is in front.
let everything = -1
var known=false
func element(_ v:Any?)->Element? { v as? Int }
func pidOf(_ el:Element)->Int32? { el>1000 ? Int32(el-1000):nil }
func props(_ el:Element,_ keys:[String])->Obj {
    if el==everything {unanswered += 1;return [:]}
    return ["AXRole":"AXTextField"]
}
func one(_ el:Element,_ key:String)->Any? {
    if !known {unanswered += 1;return nil}
    return key=="AXFocusedApplication" ? front().map{Int($0)+1000}:999
}
private func front()->Int32? {
    if let n=world["leaves"] as? Int, posted.count>=n {return world["nobody"]==nil ? 99:nil}
    if let (pid,looks)=coming {coming=(pid,max(0,looks-1));if looks==0 {return pid}}
    let pid=world["front"] as? Int32 ?? 12
    return pid==0 ? nil:pid
}
// The signs of the keys 0 to 50, alone, with Shift and, where that differs, with Command: as macOS gives them for the US layout, or "layout".
let us=["asdfhgzxcv§bqweryt123465=97-80]ou[ip\rlj'k;\\,/nm.\t `","ASDFHGZXCV±BQWERYT!@#$^%+(&_*)}OU{IP\rLJ\"K:|<?NM>\t ~"]
func signOf(_ code:UInt16,_ flags:UInt64)->String? {
    let l=world["layout"] as? [String] ?? us
    return String(Array(flags==0x20000 ? l[1]:flags==0 || l.count<3 ? l[0]:l[2])[Int(code)])
}
// Posted events are written down. macOS holds the modifiers of the last keyboard event until another event says otherwise,
// also when the program that sent it is gone: "keyboard" names the file that keeps them.
var posted=[String](), held:UInt64=0
func modifiersDown()->UInt64 {
    (world["keyboard"] as? String).flatMap{try? String(contentsOfFile:$0,encoding:.utf8)}.flatMap{UInt64($0)} ?? held
}
func note(_ s:String?,_ flags:UInt64?=nil,_ kind:CGEventType = .keyDown) {
    if let s {posted.append(s)}
    if let flags {held=flags;if let file=world["keyboard"] as? String {try! String(flags).write(toFile:file,atomically:true,encoding:.utf8)}}
    event(kind)
    if s != nil,world["joins"] as? Int==posted.count {event((world["by"] as? UInt32).flatMap(CGEventType.init) ?? .keyDown)}
}
func postModifier(_ code:UInt16,_ down:Bool,_ flags:UInt64)throws { note(nil,flags,.flagsChanged);if down && world["slowKeys"] != nil {Thread.sleep(forTimeInterval:0.15)} }
func postKey(_ code:UInt16,_ flags:UInt64,_ units:[UInt16])throws {
    if world["noEvent"] != nil {throw Fault("event")}
    note(units.isEmpty ? "key \(code) \(flags)":"text "+String(utf16CodeUnits:units,count:units.count),flags)
}
func postMedia(_ key:Int,_ flags:UInt64)throws { note("media \(key) \(flags)",flags,.null) }
// A wheel's event without a place goes to where macOS last knew the pointer: a move counts from the next request on.
var pointer=CGPoint.zero, moved=CGPoint.zero
func postScroll(_ n:Int32,_ p:CGPoint?)throws { let at=p ?? pointer;note("scroll \(n) at \(Int(at.x)),\(Int(at.y))",nil,.scrollWheel) }
func postMove(_ p:CGPoint)throws { moved=p;note("move \(Int(p.x)),\(Int(p.y))",nil,.mouseMoved) }
func postClick(_ p:CGPoint,_ right:Bool,_ n:Int)throws { note((right ? "right ":"left ")+"\(n)",nil,right ? .rightMouseDown:.leftMouseDown) }
func setup(_ q:Obj)->Obj? {
    pointer=moved
    if let w=q["scene"] as? Obj {
        world=w;blink=w["blink"] as? Int ?? 0;editing=nil;heard=nil;taken=[:];posted=[];held=0;opened=[];coming=nil
        seen=seen.mapValues{($0.n,-.infinity)};moving=(w["moving"] as? Double).map{now()-$0} ?? 0
        if let s=w["hand"] as? Double {event(.keyDown,ago:s)}
        if let s=w["viewer"] as? Double {event(.mouseMoved,ago:s);event(.flagsChanged,9,ago:s)}
        moves();shown=seen;told=now()
    }
    if q["op"] as? String == "stats" { return ["writes":writes,"secretReads":secretReads,"electron":electron,"prompts":prompts,"held":saved.count,"taken":taken,"editing":editing ?? 0,"posted":posted,"opened":opened,"modifiers":modifiersDown()] }
    return nil
}
