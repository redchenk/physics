import type { Metadata } from 'next';
import './globals.css';
import './platform-layout.css';

export const metadata: Metadata = {
  title: '格物 · 物理教学实验与探究平台',
  description: '声、光、电、力学仿真与热学传感器实测，连接学生探究、学习证据、诊断反馈与教师工作台。',
  openGraph: {
    title: '格物 · 物理教学实验与探究平台',
    description: '声、光、电、力、热交互实验，连接课堂教学与学生探究证据。',
    type: 'website',
    locale: 'zh_CN',
    images: [
      {
        url: '/og.png',
        width: 1728,
        height: 908,
        alt: '声迹声音波形教学实验台',
      },
    ],
  },
  twitter: {
    card: 'summary_large_image',
    title: '格物 · 物理教学实验与探究平台',
    description: '声、光、电、力、热交互实验，连接课堂教学与学生探究证据。',
    images: ['/og.png'],
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="zh-CN">
      <body data-app-id="gewuphysics-inquiry-v1">{children}</body>
    </html>
  );
}
