import { site } from "@/platform/site";
import { useSiteTranslation } from "@/lib/use-site-translation";
import "./floating-discovery.css";

export function FloatingDiscovery() {
  const t = useSiteTranslation();
  if (!site.discovery) return null;
  return (
    <a
      className="floating-discovery"
      href={site.discovery.href}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={t("discovery.open")}
    >
      <span className="discovery-disc" aria-hidden="true">
        <img src={site.discovery.icon} alt="" width="37" height="48" />
        <span className="discovery-flight-window">
          <span className="discovery-plane">
            <svg viewBox="0 0 28 24" fill="none">
              <path
                d="M2 3 26 10 2 22 8 12Z"
                fill="#fffaf0"
                stroke="#685333"
                strokeWidth="1.5"
                strokeLinejoin="round"
              />
              <path
                d="m8 12 18-2-15 6-3-4Zm3 4-2 5"
                stroke="#685333"
                strokeWidth="1.2"
                strokeLinejoin="round"
                strokeLinecap="round"
              />
            </svg>
          </span>
        </span>
      </span>
      <span className="discovery-label">{t("discovery.label")}</span>
    </a>
  );
}
