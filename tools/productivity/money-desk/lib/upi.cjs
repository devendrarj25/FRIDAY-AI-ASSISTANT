// FRIDAY · tools/productivity/money-desk · lib/upi
//
// The UPI link a payer's app reads from a QR code (NPCI UPI Linking Specification: pa and pn are required, am is a
// decimal amount and leaves the field open when it is missing, cu is INR, tn is a note). It only asks to be paid:
// nothing here can pay, and no server is called.
const VPA = /^[a-z0-9][a-z0-9._-]{1,254}@[a-z][a-z0-9]{1,63}$/i;

/** A UPI id, checked by its form ("name@bank"); an email address is not one. */
function vpaOf(value) {
  const text = String(value || "")
    .replace(/^upi:/i, "")
    .trim();
  return VPA.test(text) ? text : null;
}

function upiLink({ vpa, name, paise, note }) {
  const params = [
    ["pa", encodeURIComponent(vpa).replace("%40", "@")],
    ["pn", encodeURIComponent(name)],
    ...(paise ? [["am", (paise / 100).toFixed(2)]] : []),
    ["cu", "INR"],
    ...(note ? [["tn", encodeURIComponent(note)]] : []),
  ];
  return `upi://pay?${params.map(([key, value]) => `${key}=${value}`).join("&")}`;
}

module.exports = { vpaOf, upiLink };
