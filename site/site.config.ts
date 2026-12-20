import { defineSite } from "../src/platform/site-contract.ts";

export default defineSite({
  discovery: { href: "https://vietnam-discovery.vhplastic.com/", icon: "/vietnam-discovery.svg" },
  name: "BiBi Studio",
  shortName: "BiBi",
  tagline: "Touch your heart",
  url: "https://bibistudio.vn",
  locales: ["vi", "en"],
  defaultLocale: "vi",
  i18n: { autoDetect: { enabled: true, fallbackLocale: "en" } },
  // Verified BiBi Studio contact channels (reused from the existing site — do not invent new ones).
  contact: {
    phone: "0392969000",
    phoneDisplay: "0392 969 000",
    phoneInternational: "+84392969000",
    email: "bibistudio@gmail.com",
    social: [
      { id: "zalo", label: "Zalo", href: "https://zalo.me/0392969000", display: "0392 969 000" },
      {
        id: "facebook",
        label: "Facebook",
        href: "https://www.facebook.com/bidiary",
        display: "BiBi Studio",
      },
      {
        id: "messenger",
        label: "Messenger",
        href: "https://m.me/bidiary",
        display: "Nhắn tin",
        displayTranslations: { en: "Message us" },
      },
    ],
    // Meeting point saved by BiBi Studio in Google Maps.
    location: {
      name: "Đường sách Nguyễn Văn Bình",
      nameTranslations: { en: "Nguyễn Văn Bình Book Street (Đường sách Nguyễn Văn Bình)" },
      address: "Phường Bến Nghé, Quận 1, TP. Hồ Chí Minh",
      addressTranslations: {
        en: "Ben Nghe Ward, District 1, Ho Chi Minh City",
      },
      lat: 10.7805644,
      lng: 106.6998246,
      query: "Đường sách Nguyễn Văn Bình, Quận 1, TP. Hồ Chí Minh",
    },
  },
  company: {
    legalName: "Công Ty TNHH BI DIARY HANDMADE",
    address: "984/10 quốc lộ 1A, KP. 5, P. Linh Trung, Thành phố Thủ Đức, Thành phố Hồ Chí Minh",
  },
  seo: {
    indexableLocales: ["vi", "en"],
    titleSuffix: " — BiBi Studio",
    logo: "/bibi-logo.svg",
    ogImage: {
      url: "/catalogue/collection-explore-vietnam.webp",
      width: 1400,
      height: 933,
      alt: "Bộ sưu tập sổ tay và giấy BiBi Studio lấy cảm hứng từ Việt Nam",
      altTranslations: { en: "Vietnam-inspired notebooks and paper goods from BiBi Studio" },
    },
    pageImages: {
      "/": {
        url: "/share-home.jpg",
        width: 1920,
        height: 1152,
        alt: "Sổ tay, postcard, bao thư và giấy viết thư BiBi Studio trên bàn gỗ",
        altTranslations: {
          en: "BiBi Studio notebooks, postcards, envelopes and writing paper on a wooden table",
        },
      },
      "/about": {
        url: "/share-about.webp",
        width: 1536,
        height: 1024,
        alt: "Bộ sưu tập sổ tay màu nước BiBi Studio",
        altTranslations: { en: "BiBi Studio watercolor notebook collection" },
      },
    },
    description: "BiBi Studio - so tay, thiep, postcard va giay viet thu lay cam hung tu Viet Nam.",
    descriptionTranslations: {
      en: "BiBi Studio — notebooks, cards, postcards and writing paper inspired by Vietnam.",
    },
  },
  fonts: [
    {
      href: "https://fonts.googleapis.com/css2?family=Lora:ital,wght@0,400;0,500;1,400&family=Inter:wght@300;400;500;600&display=swap",
    },
  ],
  preconnect: [
    { href: "https://fonts.googleapis.com" },
    { href: "https://fonts.gstatic.com", crossOrigin: true },
  ],
  admin: {
    stockThresholds: [20, 100],
    title: "BiBi Admin",
    modules: [
      "content",
      "products",
      "inventory",
      "customers",
      "sales",
      "erp",
      "analytics",
      "accounts",
      "audit",
      "notifications",
      "settings",
      "components",
    ],
  },
});
