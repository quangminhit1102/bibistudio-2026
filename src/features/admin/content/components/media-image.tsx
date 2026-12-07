import { useEffect, useState } from "react";
import { useAdmin } from "../../services/context";
import { resolveMedia } from "../media/resolve";
export function MediaImage({
  id,
  alt,
  className = "",
  serverOnly = false,
}: {
  id: string;
  alt: string;
  className?: string;
  serverOnly?: boolean;
}) {
  const { store, session, http } = useAdmin();
  const remote = session?.kind === "http" ? http : undefined;
  const [url, setUrl] = useState("");
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    let release = () => {};
    setFailed(false);
    setUrl("");
    void resolveMedia(store, id, remote, serverOnly)
      .then((lease) => {
        if (!active) {
          lease.release();
          return;
        }
        release = lease.release;
        setUrl(lease.url);
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => {
      active = false;
      release();
    };
  }, [id, store, remote, serverOnly]);
  return url && !failed ? (
    <img src={url} alt={alt} className={className} onError={() => setFailed(true)} />
  ) : (
    <span
      className={`a-thumb a-thumb-letter ${className}`}
      title={failed ? "Không đọc được ảnh" : "Đang tải ảnh"}
    >
      {failed ? "!" : "…"}
    </span>
  );
}
