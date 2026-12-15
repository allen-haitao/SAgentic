import "./style.css";
export const metadata = {
  title: "Agent Guard · 企业智能体安全",
  description: "智能体部署、证据、发布与运行治理",
};
export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="zh-CN">
      <body>{children}</body>
    </html>
  );
}
