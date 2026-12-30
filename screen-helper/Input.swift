import CoreGraphics
import Foundation

/** True: the agent was told about the owner's hand and goes on beside it. */
var anyway=false
private var since=0.0
func beginInput(){since=ProcessInfo.processInfo.systemUptime}
/** The owner's hand is on the Mac now: an event of the last two seconds that is later than this program's own last one.
    Somebody who only watches makes no event. */
func person(_ w:Window?)->Bool {
    if anyway {return false}
    let idle=sinceInput(.combinedSessionState)   // the hardware clock does not know a hand that comes through Screen Sharing
    guard idle<2,ProcessInfo.processInfo.systemUptime-idle>since else {return false}
    guard let w,let front=focusedPid() else {return true}
    return front==w.pid
}
private func ownEvent(){since=ProcessInfo.processInfo.systemUptime+0.02}   // may be counted as input a moment later
/** An event of this request went out: what stops the rest stops it part way. */
var begun=false
/** Every event this program posts goes through here. A press or a text through Accessibility is no event. */
private func ours(_ post:()throws->Void)throws {
    if interrupted() {throw Fault("cancelled")}
    if person(nil) {throw Fault("person")}
    if let goal,focusedPid() != goal {throw Fault("front")}
    begun=true
    try post()
    ownEvent()
}
/** The app this request is for: no event goes out while another one is in front. */
private var goal:Int32?
/** Brings an app to the front, and waits until macOS says that it is there. */
private func bringFront(_ app:String)throws {
    if let pid=appNamed(app),focusedPid()==pid {goal=pid;return}
    if person(nil) {throw Fault("person")}
    guard openApp(app) else {throw Fault("front")}
    let until=ProcessInfo.processInfo.systemUptime+3
    repeat {
        if interrupted() {throw Fault("cancelled")}
        if let pid=appNamed(app),focusedPid()==pid {goal=pid;return}
        Thread.sleep(forTimeInterval:0.05)
    } while ProcessInfo.processInfo.systemUptime<until
    throw Fault("front")
}
/** The keys of sound, light and playing are no keyboard keys: macOS knows them by numbers of their own, here from 0x100 on. */
private let media:UInt16=0x100
private let named:[String:UInt16]=[
    "return":36,"enter":36,"escape":53,"esc":53,"tab":48,"space":49," ":49,"delete":51,"backspace":51,"forward-delete":117,"fwd-delete":117,
    "home":115,"end":119,"pageup":116,"page-up":116,"pagedown":121,"page-down":121,"up":126,"down":125,"left":123,"right":124,
    "f1":122,"f2":120,"f3":99,"f4":118,"f5":96,"f6":97,"f7":98,"f8":100,"f9":101,"f10":109,"f11":103,"f12":111,"f13":105,"f14":107,"f15":113,"f16":106,
    "num-0":82,"num-1":83,"num-2":84,"num-3":85,"num-4":86,"num-5":87,"num-6":88,"num-7":89,"num-8":91,"num-9":92,
    "num-plus":69,"num-minus":78,"num-multiply":67,"num-divide":75,"num-equals":81,"num-enter":76,"num-clear":71,
    "volume-up":media,"volume-down":media+1,"brightness-up":media+2,"brightness-down":media+3,"mute":media+7,
    "play-pause":media+16,"play-next":media+17,"play-previous":media+18,"keys-light-up":media+21,"keys-light-down":media+22,"keys-light-toggle":media+23
]
/** The key that gives this sign on the layout in use while `held` is down, with Shift if it needs it: never a key that gives another one.
    A digit that needs Shift comes from the number pad, because Command and 3 is another shortcut than Command, Shift and 3.
    With Command many layouts give other signs, most often Latin letters; an app reads Control that way too. */
private func keyGiving(_ sign:String,_ held:UInt64)->(UInt16,UInt64)? {
    let command:UInt64=0x100000,control:UInt64=0x40000,shift:UInt64=0x20000
    func on(_ flags:UInt64)->(UInt16,UInt64)? {(0..<51 as Range<UInt16>).first{signOf($0,flags)==sign}.map{($0,flags&shift)}}
    return on(held&command) ?? on(held&shift) ?? on(0) ?? named["num-"+sign].map{($0,0)} ?? on(shift) ?? (held&control != 0 ? on(command):nil)
}
private let modifiers:[String:UInt64]=["command":0x100000,"cmd":0x100000,"control":0x40000,"ctrl":0x40000,
    "option":0x80000,"opt":0x80000,"alt":0x80000,"shift":0x20000]
private let modifierKeys:[(UInt16,UInt64)]=[(55,0x100000),(59,0x40000),(58,0x80000),(56,0x20000)]
private func key(_ combo:String)throws -> (UInt16,UInt64) {
    var parts=combo.lowercased().split(separator:"+",omittingEmptySubsequences:false).map(String.init)
    if parts.suffix(2)==["",""] {parts.removeLast(2);parts.append("+")}   // the sign plus itself: + or cmd++
    let k=parts.removeLast().replacingOccurrences(of:"arrow-",with:"")
    let held=try parts.reduce(0 as UInt64){ guard let m=modifiers[$1] else {throw Fault("key")};return $0|m }
    guard let (code,shift)=named[k].map({($0,0)}) ?? keyGiving(k,held) else {throw Fault("key")}
    return (code,held|shift)
}
private func letGo(_ flags:UInt64) {
    var held=flags
    for (k,m) in modifierKeys.reversed() where held&m != 0 {held&=(~m);try? postModifier(k,false,held)}
}
/** Lets go of the modifiers macOS still holds, after a program of ours that ended before it could. */
func releaseModifiers(){letGo(modifiersDown());ownEvent()}
/** As a hand does it: the modifiers down, the key, the modifiers up. macOS goes on holding a modifier that only the key's event named. */
private func shortcut(_ code:UInt16,_ flags:UInt64)throws {
    var held:UInt64=0
    defer {letGo(held)}
    for (k,m) in modifierKeys where flags&m != 0 {held|=m;try postModifier(k,true,held)}
    if code<media {try postKey(code,flags,[])} else {try postMedia(Int(code-media),flags)}
}
/** The window of a picture is still where it was, and nothing lies over it at this point. It may need a moment to come to the front. */
private func reachable(_ p:CGPoint,_ number:Int,_ box:[Int])throws {
    guard displays().contains(where:{$0.contains(p)}) else {throw Fault("off_screen")}   // macOS would press at the nearest edge
    var why=""
    for _ in 0..<10 {
        let shown=shownWindows()
        why=shown.contains{$0.number==number && ints($0.box)==box} ? "covered":"moved"
        // From 20 on lie the Dock and the menu bar, whose windows can be as large as the screen and let a press through.
        if why=="covered",shown.first(where:{($0.layer<20 || $0.number==number) && $0.box.contains(p)})?.number==number {return}
        Thread.sleep(forTimeInterval:0.05)
    }
    throw Fault(why)
}
/** The Dock, the menu bar and notices have windows as large as the screen: only what macOS finds at the point says that one lies there. */
private func overlaid(_ p:CGPoint)->Bool {
    guard let pid=pidAt(p),pid != focusedPid() else {return false}
    return shownWindows().contains{$0.layer>=20 && $0.pid==pid && $0.box.contains(p)}
}
func input(_ q:Obj)throws->Obj {
    let combo=try (q["key"] as? String).map(key)
    goal=nil
    if let app=q["app"] as? String {try bringFront(app)}
    if let text=q["text"] as? String {
        var chunk=[UInt16]()
        for scalar in text.unicodeScalars {
            if chunk.count>=18 {try ours{try postKey(0,0,chunk)};chunk=[];Thread.sleep(forTimeInterval:0.03)}
            chunk.append(contentsOf:scalar.utf16)
        }
        if !chunk.isEmpty {try ours{try postKey(0,0,chunk)}}
    }
    if let (code,flags)=combo {try ours{try shortcut(code,flags)}}
    var at:CGPoint?
    if let x=q["x"] as? Double,let y=q["y"] as? Double {
        let p=CGPoint(x:x,y:y), clicks=q["clicks"] as? Int ?? 0
        at=p
        if let number=q["window"] as? Int,let box=q["frame"] as? [Int] {try reachable(p,number,box)}
        if q["window"] != nil || q["control"] != nil,overlaid(p) {throw Fault("covered")}
        try ours{try postMove(p)}
        for n in 0..<clicks {try ours{try postClick(p,q["right"] as? Bool ?? false,n+1)}}
    }
    if let lines=q["lines"] as? Int {try ours{try postScroll(Int32(clamping:lines),at)}}
    var out:Obj=["status":"sent"]
    if let role=focusedRole() {out["focus"]=role}
    return out
}
