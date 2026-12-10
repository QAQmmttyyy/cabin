import type { Meta, StoryObj } from "@storybook/react";
import { useState } from "react";
import { TakeoverOverlay } from "../components/TakeoverOverlay";
import { MOCK_DESKTOP_SVG } from "./fixtures";

function TakeoverDemo({ initialViewOnly }: { initialViewOnly: boolean }) {
  const [viewOnly, setViewOnly] = useState(initialViewOnly);
  return (
    <TakeoverOverlay
      cabin="chatfly-dev"
      session={{
        ws_url: "ws://127.0.0.1:0",
        username: "admin",
        password: "******",
        ip: "192.168.64.43",
      }}
      viewOnly={viewOnly}
      previewSlot={
        <img
          src={MOCK_DESKTOP_SVG}
          alt="Takeover preview"
          style={{ width: "100%", height: "100%", objectFit: "contain", background: "#000" }}
        />
      }
      onToggleViewOnly={() => setViewOnly((v) => !v)}
      onOpenSystemScreenSharing={() => {}}
      onClose={() => {}}
    />
  );
}

const meta: Meta<typeof TakeoverDemo> = {
  title: "远程桌面/TakeoverOverlay",
  component: TakeoverDemo,
};

export default meta;
type Story = StoryObj<typeof TakeoverDemo>;

export const 键鼠已接管态: Story = {
  args: { initialViewOnly: false },
};

export const 仅观看态: Story = {
  args: { initialViewOnly: true },
};
