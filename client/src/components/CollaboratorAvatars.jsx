export default function CollaboratorAvatars({ users = [], currentUserId }) {
  if (!users.length) return null;

  // Deduplicate by userId in case same user has multiple tabs, keeping latest cursor/typing state
  const uniqueMap = new Map();
  for (const u of users) {
    const existing = uniqueMap.get(u.userId);
    if (!existing || u.isTyping) {
      uniqueMap.set(u.userId, u);
    }
  }
  const uniqueUsers = Array.from(uniqueMap.values());
  const visible = uniqueUsers.slice(0, 5);
  const overflow = uniqueUsers.length - visible.length;

  return (
    <div className="flex items-center gap-2">
      <div className="flex -space-x-2">
        {visible.map((u) => {
          const initials = (u.name || 'U')
            .split(' ')
            .map((p) => p[0])
            .join('')
            .slice(0, 2)
            .toUpperCase();
          const isSelf = u.userId === currentUserId;

          return (
            <div key={u.userId} className="group relative">
              <div
                className="relative flex h-8 w-8 items-center justify-center rounded-full border-2 border-white text-xs font-semibold text-white shadow-sm ring-1 ring-slate-200 transition-transform group-hover:z-10 group-hover:scale-105"
                style={{ backgroundColor: u.avatarColor || '#2563EB' }}
              >
                {initials}
                <span
                  className={`absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full border-2 border-white ${
                    u.isTyping ? 'animate-pulse bg-amber-400' : 'bg-emerald-500'
                  }`}
                />
              </div>

              <div className="pointer-events-none absolute right-0 top-10 z-40 hidden w-48 rounded-lg border border-slate-200 bg-slate-900 p-2.5 text-xs text-white shadow-lg group-hover:block">
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate font-semibold">
                    {u.name} {isSelf ? '(You)' : ''}
                  </span>
                  <span className="rounded bg-slate-700 px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-slate-200">
                    {u.role}
                  </span>
                </div>
                <p className="mt-1 text-[11px] text-slate-300">
                  {u.isTyping
                    ? 'Typing...'
                    : `Ln ${u.cursor?.line || 1}, Col ${u.cursor?.column || 1}`}
                </p>
              </div>
            </div>
          );
        })}

        {overflow > 0 && (
          <div className="flex h-8 w-8 items-center justify-center rounded-full border-2 border-white bg-slate-200 text-xs font-semibold text-slate-700">
            +{overflow}
          </div>
        )}
      </div>

      <span className="hidden text-xs font-medium text-slate-500 lg:inline">
        {uniqueUsers.length} online
      </span>
    </div>
  );
}
