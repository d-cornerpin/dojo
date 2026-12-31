import AppKit
import ApplicationServices
import Foundation

typealias Element=AXUIElement
private var enabled=[pid_t:Date]()
func startAX(){ AXUIElementSetMessagingTimeout(everything,0.12) }
func trust(_ ask:Bool)->Bool {
    ask ? AXIsProcessTrustedWithOptions(["AXTrustedCheckOptionPrompt":true] as CFDictionary) : AXIsProcessTrusted()
}
private func counted(_ code:AXError){
    if code == .cannotComplete || code == .invalidUIElement || code == .failure { unanswered+=1 }
}
func props(_ el:Element,_ keys:[String])->Obj {
    if ProcessInfo.processInfo.systemUptime >= deadline {unanswered+=1;return [:]}
    var reply:CFArray?
    let code=AXUIElementCopyMultipleAttributeValues(el,keys as CFArray,[],&reply)
    counted(code)
    guard let values=reply as? [AnyObject], values.count==keys.count else{return [:]}
    var out=Obj()
    for (k,v) in zip(keys,values) {
        if CFGetTypeID(v)==AXValueGetTypeID(), AXValueGetType(v as! AXValue) == .axError {
            var e=AXError.success
            if AXValueGetValue(v as! AXValue,.axError,&e) {
                counted(e)
                if k=="AXSubrole" && e != .noValue && e != .attributeUnsupported {out["uncertain"]=true}
            }
        } else {out[k]=v}
    }
    return out
}
/** The element that stands for the whole Mac. */
let everything=AXUIElementCreateSystemWide()
/** One value by itself. */
func one(_ el:Element,_ key:String)->Any? {
    var v:CFTypeRef?
    counted(AXUIElementCopyAttributeValue(el,key as CFString,&v))
    return v
}
func pidOf(_ el:Element)->Int32? {
    var pid:Int32=0
    return AXUIElementGetPid(el,&pid) == .success ? pid:nil
}
func element(_ v:Any?)->Element? {
    guard let v,CFGetTypeID(v as AnyObject)==AXUIElementGetTypeID() else{return nil}
    return (v as! Element)
}
private func rect(_ a:Obj)->CGRect {
    var p=CGPoint.zero,s=CGSize.zero
    guard let x=a["AXPosition"],let y=a["AXSize"],CFGetTypeID(x as AnyObject)==AXValueGetTypeID(),
        CFGetTypeID(y as AnyObject)==AXValueGetTypeID(),AXValueGetValue(x as! AXValue,.cgPoint,&p),
        AXValueGetValue(y as! AXValue,.cgSize,&s) else{return .null}
    return CGRect(origin:p,size:s)
}
private func windows(_ which:CGWindowListOption=[.optionOnScreenOnly,.excludeDesktopElements])->[Obj] {
    (CGWindowListCopyWindowInfo(which,kCGNullWindowID) as? [Obj]) ?? []
}
/** Who owns the windows, front first: those on the screen, or all. */
func owners(_ all:Bool)->[(pid:Int32,name:String)] {
    (all ? windows([.optionAll]):windows()).compactMap{ w in
        (w["kCGWindowOwnerPID"] as? Int32).map{($0,w["kCGWindowOwnerName"] as? String ?? "")}
    }
}
/** The windows on the screen that can be seen, front first. */
func shownWindows()->[(number:Int,pid:Int32,box:CGRect,layer:Int)] {
    windows().compactMap{ n in
        guard let number=n["kCGWindowNumber"] as? Int,let pid=n["kCGWindowOwnerPID"] as? Int32,let b=n["kCGWindowBounds"] as? [String:Double],
            let x=b["X"],let y=b["Y"],let w=b["Width"],let h=b["Height"],n["kCGWindowAlpha"] as? Double != 0 else {return nil}
        return (number,pid,CGRect(x:x,y:y,width:w,height:h),n["kCGWindowLayer"] as? Int ?? 0)
    }
}
func displays()->[CGRect] {
    var ids=[CGDirectDisplayID](repeating:0,count:16), n:UInt32=0
    CGGetActiveDisplayList(16,&ids,&n)
    return ids.prefix(Int(n)).map(CGDisplayBounds)
}
/** Whose control lies at a point of the screen. */
func pidAt(_ p:CGPoint)->Int32? {
    var el:AXUIElement?
    counted(AXUIElementCopyElementAtPosition(everything,Float(p.x),Float(p.y),&el))
    return el.flatMap(pidOf)
}
func program(_ pid:Int32)->NSRunningApplication? {NSRunningApplication(processIdentifier:pid)}
func scriptable(_ app:NSRunningApplication)->Bool {
    let bundle=app.bundleURL.flatMap{Bundle(url:$0)}
    return bundle?.object(forInfoDictionaryKey:"OSAScriptingDefinition") != nil || bundle?.object(forInfoDictionaryKey:"NSAppleScriptEnabled") as? Bool == true
}
private let electron="Electron Framework.framework"
/** Chromium and the apps built on it draw web pages whose controls macOS is not told about. Electron tells when asked, see focus. */
func hidesPages(_ pid:Int32)->Bool {
    guard let folder=asked({program(pid)})?.bundleURL?.appendingPathComponent("Contents/Frameworks"),
          let names=try? FileManager.default.contentsOfDirectory(atPath:folder.path) else {return false}
    return !names.contains(electron) && names.contains{
        $0.hasSuffix(" Framework.framework") && FileManager.default.fileExists(atPath:folder.appendingPathComponent($0+"/Resources/icudtl.dat").path)
    }
}
func openApp(_ name:String)->Bool {
    let open=Process()   // starts an app that is not running, and brings one that is to the front
    let running=appNamed(name).flatMap(program)?.bundleURL?.path   // its name on the screen may differ from its file's
    open.executableURL=URL(fileURLWithPath:"/usr/bin/open");open.arguments=["-a",running ?? name]
    open.standardError=FileHandle.nullDevice
    guard (try? open.run()) != nil else {return false}
    open.waitUntilExit()
    return open.terminationStatus==0
}
/** How many events of these kinds the session has seen, from anybody: also those that come through Screen Sharing. */
func eventsSeen(_ kinds:[CGEventType])->Int {kinds.reduce(0){$0+Int(CGEventSource.counterForEventType(.combinedSessionState,eventType:$1))}}
/** Seconds since the last of them. */
func sinceInput(_ kinds:[CGEventType])->Double {
    kinds.map{ CGEventSource.secondsSinceLastEventType(.combinedSessionState,eventType:$0) }.min() ?? .infinity
}
/** The window in hand of this program, or of the one in front. */
func focus(_ program:Int32?,_ menu:Bool)throws->Window {
    guard let app=program.map(AXUIElementCreateApplication) ?? frontApp(),let pid=pidOf(app) else {throw Fault("no_app")}
    let process=asked{NSRunningApplication(processIdentifier:pid)}
    if let date=process?.launchDate,enabled[pid] != date,
       let url=process?.bundleURL,FileManager.default.fileExists(atPath:url.appendingPathComponent("Contents/Frameworks/"+electron).path) {
        AXUIElementSetAttributeValue(app,"AXManualAccessibility" as CFString,kCFBooleanTrue)
        enabled[pid]=date
        Thread.sleep(forTimeInterval:0.15)
    }
    let a=props(app,["AXFocusedWindow","AXMainWindow","AXMenuBar"])
    guard let base=element(a["AXFocusedWindow"]) ?? element(a["AXMainWindow"]) else {throw Fault("no_window")}
    let x=props(base,["AXSheets","AXRole","AXSubrole"])
    let sheet=(x["AXSheets"] as? [Element])?.first
    let window=sheet ?? base
    let details=props(window,["AXTitle","AXPosition","AXSize"]), frame=rect(details)
    guard usable(frame) else {throw Fault("no_window")}
    let title=details["AXTitle"] as? String ?? ""
    let numbers=shownWindows().filter{$0.pid==pid && usable($0.box) && ints($0.box)==ints(frame)}.map{$0.number}
    let dialog=sheet != nil || x["AXRole"] as? String=="AXSheet" || (x["AXSubrole"] as? String ?? "").contains("Dialog")
    let target=menu ? element(a["AXMenuBar"]):window
    guard let target else {throw Fault("no_menu")}
    return Window(el:target,app:process?.localizedName ?? "",title:title,pid:pid,box:ints(frame),
                  sheet:dialog ? title:nil,numbers:numbers)
}
func value(_ el:Element)->String? {
    let a=props(el,["AXValue"])["AXValue"]
    return (a as? NSNumber)?.stringValue ?? a as? String
}
func attributes(_ el:Element)->Info? {
    let a=props(el,["AXRole","AXSubrole","AXTitle","AXDescription","AXEnabled","AXPosition","AXSize","AXTitleUIElement","AXPlaceholderValue"])
    guard let role=a["AXRole"] as? String else{return nil}
    let secure=(role.contains("Text") && a["uncertain"] != nil) || (a["AXSubrole"] as? String)=="AXSecureTextField" || role=="AXSecureTextField"
    var title=a["AXTitle"] as? String ?? ""
    if title.isEmpty {title=a["AXDescription"] as? String ?? ""}
    var label:String?
    if title.isEmpty, let other=element(a["AXTitleUIElement"]) {
        let b=props(other,["AXRole","AXTitle","AXSubrole"])
        label=b["AXTitle"] as? String
        if b["AXRole"] as? String=="AXStaticText" && b["AXSubrole"] as? String != "AXSecureTextField" && b["uncertain"] == nil {label=value(other) ?? label}
    }
    guard ProcessInfo.processInfo.systemUptime < deadline else {unanswered+=1;return nil}
    var names:CFArray?, edit=DarwinBoolean(false)
    counted(AXUIElementCopyActionNames(el,&names))
    if role.contains("Text") || role=="AXComboBox" {counted(AXUIElementIsAttributeSettable(el,"AXValue" as CFString,&edit))}
    return Info(role:role,subrole:a["AXSubrole"] as? String ?? "",title:title,label:label,placeholder:a["AXPlaceholderValue"] as? String,frame:rect(a),
                secure:secure,enabled:a["AXEnabled"] as? Bool ?? true,editable:edit.boolValue,
                press:(names as? [String] ?? []).contains("AXPress"))
}
func children(_ el:Element,_ visible:Bool)->[Element] {
    if ProcessInfo.processInfo.systemUptime >= deadline {unanswered+=1;return []}
    let keys=visible ? ["AXVisibleRows","AXChildren"]:["AXChildren"]
    for key in keys {
        var count:CFIndex=0
        counted(AXUIElementGetAttributeValueCount(el,key as CFString,&count))
        if count<=0 {continue}
        var values:CFArray?
        counted(AXUIElementCopyAttributeValues(el,key as CFString,0,min(count,2500),&values))
        omitted+=max(0,count-2500)
        if let kids=values as? [Element],!kids.isEmpty {return kids}
    }
    return []
}
/** Puts the keyboard focus in a field. False: the app did not follow. */
func focusField(_ el:Element)->Bool {
    counted(AXUIElementSetAttributeValue(el,"AXFocused" as CFString,kCFBooleanTrue))
    for _ in 0..<8 {
        if props(el,["AXFocused"])["AXFocused"] as? Bool==true {return true}
        Thread.sleep(forTimeInterval:0.03)
    }
    return false
}
func apply(_ el:Element,_ kind:String,_ text:String)throws {
    switch kind {
    case "type": counted(AXUIElementSetAttributeValue(el,"AXValue" as CFString,text as CFString))
    case "check","click": counted(AXUIElementPerformAction(el,"AXPress" as CFString))
    case "select":
        counted(AXUIElementPerformAction(el,"AXPress" as CFString))
        for _ in 0..<15 {
            if interrupted(){throw Fault("cancelled")}
            let items=children(el,false).flatMap{ children($0,false) }
                .filter{ props($0,["AXTitle"])["AXTitle"] as? String==text }
            if items.count==1 {counted(AXUIElementPerformAction(items[0],"AXPress" as CFString));return}
            Thread.sleep(forTimeInterval:0.04)
        }
        throw Fault("option")
    default:throw Fault("unsupported")
    }
}

/** The modifiers held in this session, by anybody. */
func modifiersDown()->UInt64 {CGEventSource.flagsState(.combinedSessionState).rawValue & 0x1e0000}
/** What a key gives on the keyboard layout in use, alone, with Shift or with Command. The event itself has no sign on this queue; AppKit's has. */
func signOf(_ code:UInt16,_ flags:UInt64)->String? {
    let e=CGEvent(keyboardEventSource:nil,virtualKey:code,keyDown:true)
    e?.flags=CGEventFlags(rawValue:flags)
    return e.flatMap{NSEvent(cgEvent:$0)}?.characters
}
private func post(_ events:[CGEvent?])throws {
    guard !events.contains(where:{$0==nil}) else {throw Fault("event")}
    for e in events {e!.post(tap:.cghidEventTap)}
}
func postKey(_ code:UInt16,_ flags:UInt64,_ units:[UInt16])throws {
    try post([true,false].map{ down in
        let e=CGEvent(keyboardEventSource:nil,virtualKey:code,keyDown:down)
        e?.flags=CGEventFlags(rawValue:flags)
        if !units.isEmpty {e?.keyboardSetUnicodeString(stringLength:units.count,unicodeString:units)}
        return e
    })
}
func postMedia(_ key:Int,_ flags:UInt64)throws {
    try post([0xa,0xb].map{ state in   // down, up
        NSEvent.otherEvent(with:.systemDefined,location:.zero,modifierFlags:NSEvent.ModifierFlags(rawValue:UInt(flags)|UInt(state<<8)),
            timestamp:0,windowNumber:0,context:nil,subtype:8,data1:key<<16|state<<8,data2:-1)?.cgEvent
    })
}
/** One modifier key goes down or up; flags is what is held after that. */
func postModifier(_ code:UInt16,_ down:Bool,_ flags:UInt64)throws {
    let e=CGEvent(keyboardEventSource:nil,virtualKey:code,keyDown:down)
    e?.type = .flagsChanged;e?.flags=CGEventFlags(rawValue:flags)
    try post([e])
}
/** At a place, or where the pointer is. A wheel's event without a place goes to where the pointer was before a move just made. */
func postScroll(_ lines:Int32,_ p:CGPoint?)throws {
    let e=CGEvent(scrollWheelEvent2Source:nil,units:.line,wheelCount:1,wheel1:lines,wheel2:0,wheel3:0)
    if let p {e?.location=p}
    try post([e])
}
func postMove(_ p:CGPoint)throws {try post([CGEvent(mouseEventSource:nil,mouseType:.mouseMoved,mouseCursorPosition:p,mouseButton:.left)])}
func postClick(_ p:CGPoint,_ right:Bool,_ n:Int)throws {
    try post([right ? .rightMouseDown:.leftMouseDown,right ? .rightMouseUp:.leftMouseUp].map{ (kind:CGEventType) in
        let e=CGEvent(mouseEventSource:nil,mouseType:kind,mouseCursorPosition:p,mouseButton:right ? .right:.left)
        e?.setIntegerValueField(.mouseEventClickState,value:Int64(n))
        return e
    })
}
