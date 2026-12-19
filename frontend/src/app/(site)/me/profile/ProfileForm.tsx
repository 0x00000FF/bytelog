"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Avatar } from "@/components/Avatar";
import { Icon, faCircleExclamation, faPaperclip, faSpinner, faXmark } from "@/components/icons";
import { ApiError, api, uploadFile } from "@/lib/api-client";
import type { Profile } from "@/lib/types";

const AVATAR_TYPES = "image/png,image/jpeg,image/gif,image/webp";

export function ProfileForm({ profile }: { profile: Profile }) {
  const router = useRouter();
  const [displayName, setDisplayName] = useState(profile.displayName ?? "");
  const [bio, setBio] = useState(profile.bio ?? "");
  const [avatarId, setAvatarId] = useState<string | null>(profile.avatarUrl?.split("/").pop() ?? null);
  const [picked, setPicked] = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    if (!picked) return;
    const url = URL.createObjectURL(picked);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- object URL for the picked file
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [picked]);

  const shownUrl = preview ?? (avatarId ? `/api/files/${avatarId}` : null);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErrors([]);
    setSaved(false);
    try {
      let fileId = avatarId;
      if (picked) fileId = (await uploadFile(picked, picked.name, false)).id;
      await api("/api/me/profile", { method: "PUT", json: { displayName, bio, avatarFileId: fileId } });
      setAvatarId(fileId);
      setPicked(null);
      setPreview(null);
      setSaved(true);
      router.refresh();
    } catch (err) {
      setErrors(err instanceof ApiError ? err.messages : ["저장하지 못했습니다."]);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="profile-form" onSubmit={save}>
      <div className="avatar-edit">
        <Avatar name={displayName || profile.username} url={shownUrl} size={96} />
        <div className="avatar-actions">
          <label className="link-button file-picker">
            <Icon icon={faPaperclip} /> 사진 선택
            <input type="file" accept={AVATAR_TYPES} onChange={(e) => { setPicked(e.target.files?.[0] ?? null); e.target.value = ""; }} />
          </label>
          {shownUrl && (
            <button type="button" className="link-button danger" onClick={() => { setPicked(null); setPreview(null); setAvatarId(null); }}>
              <Icon icon={faXmark} /> 사진 삭제
            </button>
          )}
        </div>
      </div>
      <label className="field">
        <span>이름</span>
        <input value={displayName} placeholder={profile.username} maxLength={40} onChange={(e) => setDisplayName(e.target.value)} />
      </label>
      <label className="field">
        <span>소개</span>
        <textarea className="plain" rows={5} maxLength={500} value={bio} onChange={(e) => setBio(e.target.value)} />
      </label>
      {errors.length > 0 && <ul className="error">{errors.map((m, i) => <li key={i}><Icon icon={faCircleExclamation} /> {m}</li>)}</ul>}
      <div className="actions">
        {saved && <Link href={`/u/${encodeURIComponent(profile.username)}`} className="muted">프로필 보기</Link>}
        <button type="submit" disabled={busy}>{busy && <Icon icon={faSpinner} spin />} 저장</button>
      </div>
    </form>
  );
}
