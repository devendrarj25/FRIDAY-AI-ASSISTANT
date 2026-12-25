// FRIDAY · tools/system/event-logs · lib/event-kb
//
// A local table of the Windows events people most often ask about: what each means and what to do. Keyed by
// the provider (without the "Microsoft-Windows-" prefix, lower case) and the event id. Pure data.

const KB = Object.freeze({
  "kernel-power#41": [
    "The PC restarted without shutting down cleanly (power loss, a hard reset, a crash or a hang).",
    "If it repeats, check the power supply, overheating and drivers; a bugcheck code here means a blue screen.",
  ],
  "eventlog#6005": ["The event log service started: Windows booted.", "Informational."],
  "eventlog#6006": ["The event log service stopped: a clean shutdown.", "Informational."],
  "eventlog#6008": [
    "The previous shutdown was unexpected.",
    "Look just before it for Kernel-Power 41, a bugcheck or disk errors.",
  ],
  "eventlog#6009": ["Windows version information logged at boot.", "Informational."],
  "eventlog#6013": ["System uptime, logged once a day.", "Informational."],
  "user32#1074": [
    "A program or person started a shutdown or restart (the message says which and why).",
    "Informational; useful to see what restarted the PC.",
  ],
  "user32#1076": ["The reason given for an unexpected shutdown.", "Informational."],
  "application error#1000": [
    "A program crashed (the message names the program and the faulting module).",
    "Update or repair that program; a repeating module points at the cause.",
  ],
  "application hang#1002": [
    "A program stopped responding and was closed.",
    "Update the program; check disk and memory pressure.",
  ],
  "windows error reporting#1001": [
    "Windows Error Reporting filed a problem report (crash, hang or other fault).",
    "The Event Name line tells the kind (APPCRASH, BlueScreen ...).",
  ],
  "wer-systemerrorreporting#1001": [
    "The PC recovered from a blue screen (bugcheck); the code is in the message.",
    "Note the bugcheck code; update drivers, BIOS and Windows; test memory if it repeats.",
  ],
  "bugcheck#1001": [
    "The PC recovered from a blue screen (bugcheck).",
    "Note the code; update drivers and test memory if it repeats.",
  ],
  "disk#7": ["A disk has a bad block.", "Back up now and check the drive's health (SMART)."],
  "disk#11": [
    "The disk controller reported an error.",
    "Check cables and the drive's health; update storage drivers.",
  ],
  "disk#51": [
    "An error was detected during a paging operation.",
    "Check the drive's health and cables.",
  ],
  "disk#153": [
    "A disk I/O operation was retried.",
    "Occasional is fine; many mean a failing drive or cable.",
  ],
  "ntfs#55": ["The file system structure on a drive is corrupt.", "Run chkdsk on that drive."],
  "ntfs#98": ["A volume was checked and is healthy or was repaired.", "Informational."],
  "volmgr#161": ["Dump file creation failed.", "Check the page file and free disk space."],
  "whea-logger#17": [
    "A corrected hardware error (often PCI Express).",
    "Usually harmless; update chipset drivers if it floods.",
  ],
  "whea-logger#18": [
    "A fatal hardware error (CPU, memory or bus).",
    "Check cooling, overclocking and memory.",
  ],
  "whea-logger#19": ["A corrected hardware error.", "Usually harmless."],
  "whea-logger#47": ["A corrected memory error.", "Test memory if it repeats."],
  "service control manager#7000": [
    "A service failed to start.",
    "The message names the service; check whether its program still exists.",
  ],
  "service control manager#7001": [
    "A service did not start because a service it depends on failed.",
    "Fix the dependency first.",
  ],
  "service control manager#7009": [
    "A service took too long to start.",
    "Often harmless at boot; a repeat points at a slow disk or a broken service.",
  ],
  "service control manager#7011": ["A service did not answer in time.", "Usually transient."],
  "service control manager#7023": [
    "A service stopped with an error.",
    "The message names the service and the error.",
  ],
  "service control manager#7026": [
    "A boot or system start driver failed to load.",
    "Update or remove that driver.",
  ],
  "service control manager#7031": [
    "A service ended unexpectedly.",
    "The recovery action is in the message; update the program it belongs to.",
  ],
  "service control manager#7034": [
    "A service ended unexpectedly.",
    "Update the program it belongs to.",
  ],
  "distributedcom#10016": [
    "A program asked for COM permission it does not have.",
    "Very common and almost always harmless.",
  ],
  "distributedcom#10010": ["A COM server did not register in time.", "Usually harmless."],
  "kernel-general#12": [
    "The operating system started (boot time is in the message).",
    "Informational.",
  ],
  "kernel-general#13": ["The operating system shut down.", "Informational."],
  "kernel-boot#27": ["The boot type (cold, fast startup, resume).", "Informational."],
  "kernel-processor-power#37": [
    "The CPU is being limited by the firmware (heat or power).",
    "Check cooling and the power plan.",
  ],
  "time-service#129": [
    "The clock could not reach a time server.",
    "Check the network; usually transient.",
  ],
  "time-service#134": ["A time server name could not be resolved.", "Check DNS and the network."],
  "tcpip#4199": [
    "Another device on the network uses this PC's IP address.",
    "Restart the router or set a reserved address.",
  ],
  "dns client events#1014": [
    "A name could not be resolved in time.",
    "Usually transient; check the DNS server if it repeats.",
  ],
  "windowsupdateclient#19": ["An update installed successfully.", "Informational."],
  "windowsupdateclient#20": [
    "An update failed to install (the error code is in the message).",
    "Retry Windows Update; search the code if it repeats.",
  ],
  "windowsupdateclient#43": ["An update started installing.", "Informational."],
  "windowsupdateclient#31": [
    "Windows Update could not download an update.",
    "Check the network and free space.",
  ],
  "winlogon#7001": ["A person signed in.", "Informational."],
  "winlogon#7002": ["A person signed out.", "Informational."],
  "windows defender#1116": [
    "Microsoft Defender found malware or unwanted software.",
    "Open Windows Security to see what was found and the action taken.",
  ],
  "windows defender#1117": [
    "Microsoft Defender acted on malware.",
    "Open Windows Security to review.",
  ],
  "windows defender#5001": [
    "Microsoft Defender real-time protection was turned off.",
    "Turn it back on in Windows Security unless you meant this.",
  ],
  "esent#455": [
    "A database engine (used by search or other services) could not open a log file.",
    "Usually harmless.",
  ],
  ".net runtime#1026": [
    "A .NET program crashed with an unhandled exception.",
    "Update that program.",
  ],
  "sidebyside#33": [
    "A program's runtime libraries are missing or mismatched.",
    "Reinstall the Visual C++ runtimes or the program.",
  ],
  "application popup#26": ["Windows showed an error dialog.", "The message has the text."],
  "diagnostics-performance#100": [
    "Boot performance was measured (boot time in the message).",
    "Informational.",
  ],
});

const key = (source, id) =>
  `${String(source || "")
    .trim()
    .toLowerCase()
    .replace(/^microsoft-windows-/, "")}#${Number(id)}`;

/** What one event means, or null when the local table does not know it. */
function explainEvent(source, eventId) {
  const hit = KB[key(source, eventId)];
  return hit ? { meaning: hit[0], advice: hit[1] } : null;
}

module.exports = { KB, explainEvent };
