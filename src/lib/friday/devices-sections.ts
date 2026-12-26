/** The sections of Devices and its address: `/devices?section=`. */
import { sectionLink } from "./section-link";

export const DEVICES_ADDRESS = sectionLink({
  path: "/devices",
  sections: [
    { key: "phone", label: "Phone by cable" },
    { key: "bluetooth", label: "Bluetooth" },
    { key: "wifi", label: "On this WiFi" },
    { key: "companion", label: "FRIDAY on your phone" },
  ],
});
