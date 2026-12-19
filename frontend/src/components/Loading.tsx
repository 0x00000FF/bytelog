import { Icon, faSpinner } from "./icons";

/** Stands in for the part of a page whose data is still on its way. */
export function Loading({ inline = false }: { inline?: boolean }) {
  return (
    <div className={inline ? "loading inline" : "loading"} role="status" aria-label="불러오는 중">
      <Icon icon={faSpinner} spin />
    </div>
  );
}
