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
/** Every event this program posts goes through here. A press or a text through Accessibility is no event. */
func ours(_ post:()throws->Void)throws {
    if interrupted() {throw Fault("cancelled")}
    if person(nil) {throw Fault("person")}
    try post()
    since=ProcessInfo.processInfo.systemUptime+0.02   // our own event may be counted as input a moment later
}
