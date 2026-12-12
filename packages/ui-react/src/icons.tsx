import type { ReactNode } from "react";

// Icons are drawn as inline SVG, which a strict Content Security Policy
// allows and which needs no font or image request.
function Svg({ children }: { children: ReactNode }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {children}
    </svg>
  );
}
const path = (d: string) => () => (
  <Svg>
    <path d={d} />
  </Svg>
);

export const MenuIcon = path("M4 6h16M4 12h16M4 18h16");
export const PlusIcon = path("M12 5v14M5 12h14");
export const CloseIcon = path("M6 6l12 12M18 6L6 18");
export const BackIcon = path("M15 5l-7 7 7 7");
export const DownIcon = path("M12 5v14M5 12l7 7 7-7");
export const SendIcon = path("M5 12h14M13 6l6 6-6 6");
export const StopIcon = path("M7 7h10v10H7z");
export const ImageIcon = path(
  "M4 5h16v14H4zM4 16l4.5-4.5 4 4 2.5-2.5 5 5M15 9.5h.01",
);
export const EditIcon = path("M4 20h4L19 9l-4-4L4 16v4zM13.5 6.5l4 4");
export const TrashIcon = path(
  "M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6",
);
export const GearIcon = path(
  "M12 9a3 3 0 100 6 3 3 0 000-6zM12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M4.9 19.1L7 17M17 7l2.1-2.1",
);
export const ChatIcon = path("M4 5h16v11H9l-5 4V5zM8 9h8M8 12.5h5");
