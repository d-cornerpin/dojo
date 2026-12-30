import CoreGraphics
import Foundation
typealias Element = Int
var world: Obj = [:], writes = 0, secretReads = 0, electron = 0, prompts = 0
func node(_ n:Int) -> Obj { (world["nodes"] as? [String:Obj])?[String(n)] ?? [:] }
func trust(_ ask:Bool) -> Bool { if ask {prompts += 1}; return world["trusted"] as? Bool ?? true }
// The programs of the scene, front first. "behind" has no window on the screen. "blink": macOS denies any program that many times.
struct Program { let processIdentifier:Int32, localizedName:String?, bundleIdentifier:String?, isActive:Bool }
var blink=0
func programs()->[Obj] { world["apps"] as? [Obj] ?? [["pid":Int32(12),"name":"Trips","front":true]] }
func owners(_ all:Bool)->[(pid:Int32,name:String)] {
    programs().filter{all || $0["behind"]==nil}.map{($0["pid"] as! Int32,$0["name"] as! String)}
}
func program(_ pid:Int32)->Program? {
    if blink>0 {blink-=1;return nil}
    return programs().first{$0["pid"] as? Int32==pid}.map{Program(processIdentifier:pid,localizedName:$0["name"] as? String,bundleIdentifier:$0["bundle"] as? String,isActive:$0["front"] != nil)}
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
    if world["frozen"] != nil { unanswered += 1; throw Fault("no_window") }
    if world["closed"] != nil { throw Fault("no_window") }
    let win = world["win"] as? Int ?? 1
    return Window(el:win,app:"Trips",title:world["title"] as? String ?? "Trip",pid:program ?? 12,box:[-800,0,800,600],
        sheet:world["sheet"] as? String, numbers:world["numbers"] as? [Int] ?? [7])
}
// "shown": the windows on the screen, front first, as [number, layer, x, y, width, height]; the first one leaves after "leaving" looks.
// "displays": where a point can be pressed.
func shownWindows()->[(number:Int,pid:Int32,box:CGRect,layer:Int)] {
    if let n=world["leaving"] as? Int {world["leaving"]=n>0 ? n-1:nil;if n==0 {world["shown"]=Array((world["shown"] as! [[Double]]).dropFirst())}}
    return (world["shown"] as? [[Double]] ?? [[7,0,-800,0,800,600]]).map{(Int($0[0]),12,CGRect(x:$0[2],y:$0[3],width:$0[4],height:$0[5]),Int($0[1]))}
}
func onDisplay(_ p:CGPoint)->Bool {
    (world["displays"] as? [[Double]] ?? [[-800,0,800,600],[0,0,1000,800]]).contains{CGRect(x:$0[0],y:$0[1],width:$0[2],height:$0[3]).contains(p)}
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
// The two clocks of macOS. "hand" is a hand on the Mac's own keyboard and mouse so many seconds ago; "remote" is one that
// comes through Screen Sharing, and only the session clock knows it. An event of this program moves both. "joins": a hand
// comes to the keyboard after that many events.
var hardware = -Double.infinity, session = -Double.infinity
func now()->Double { ProcessInfo.processInfo.systemUptime }
func sinceInput(_ clock:CGEventSourceStateID)->Double {
    if let n=world["joins"] as? Int, posted.count>=n { session=now() }
    return now()-(clock == .combinedSessionState ? session:hardware)
}
func focusedPid()->Int32? {
    if let n=world["leaves"] as? Int, posted.count>=n {return 99}
    if let (pid,looks)=coming {coming=(pid,max(0,looks-1));if looks==0 {return pid}}
    return world["front"] as? Int32 ?? 12
}
func focusedRole()->String? { "AXTextField" }
func keyGiving(_ sign:String)->(UInt16,UInt64)? {
    for (list,flags) in [("layout",0),("shifted",0x20000)] as [(String,UInt64)] {
        if let code=(world[list] as? [String:Int])?[sign] {return (UInt16(code),flags)}
    }
    return nil
}
// Posted events are written down. macOS holds the modifiers of the last keyboard event until another event says otherwise,
// also when the program that sent it is gone: "keyboard" names the file that keeps them.
var posted=[String](), held:UInt64=0
func modifiersDown()->UInt64 {
    (world["keyboard"] as? String).flatMap{try? String(contentsOfFile:$0,encoding:.utf8)}.flatMap{UInt64($0)} ?? held
}
func note(_ s:String?,_ flags:UInt64?=nil) {
    if let s {posted.append(s)}
    if let flags {held=flags;if let file=world["keyboard"] as? String {try! String(flags).write(toFile:file,atomically:true,encoding:.utf8)}}
    hardware=now();session=now()
}
func postModifier(_ code:UInt16,_ down:Bool,_ flags:UInt64)throws { note(nil,flags);if down && world["slowKeys"] != nil {Thread.sleep(forTimeInterval:0.15)} }
func postKey(_ code:UInt16,_ flags:UInt64,_ units:[UInt16])throws {
    note(units.isEmpty ? "key \(code) \(flags)":"text "+String(utf16CodeUnits:units,count:units.count),flags)
    if world["noEvent"] != nil {throw Fault("event")}
}
func postMedia(_ key:Int,_ flags:UInt64)throws { note("media \(key) \(flags)",flags) }
func postScroll(_ n:Int32)throws { note("scroll \(n)") }
func postMove(_ p:CGPoint)throws { note("move \(Int(p.x)),\(Int(p.y))") }
func postClick(_ p:CGPoint,_ right:Bool,_ n:Int)throws { note((right ? "right ":"left ")+"\(n)") }
func setup(_ q:Obj)->Obj? {
    if let w=q["scene"] as? Obj {
        world=w;blink=w["blink"] as? Int ?? 0;editing=nil;heard=nil;taken=[:];posted=[];held=0;opened=[];coming=nil
        hardware=now()-(w["hand"] as? Double ?? .infinity)
        session=max(hardware,now()-(w["remote"] as? Double ?? .infinity))
    }
    if q["op"] as? String == "stats" { return ["writes":writes,"secretReads":secretReads,"electron":electron,"prompts":prompts,"held":saved.count,"taken":taken,"editing":editing ?? 0,"posted":posted,"opened":opened,"modifiers":modifiersDown()] }
    return nil
}
