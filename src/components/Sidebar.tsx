import React from "react";

export interface SidebarItem {
  name: string;
  hasInput: boolean;
  dirty: boolean;
}

interface SidebarProps {
  items: SidebarItem[];
  activeName: string | null;
  hasProject: boolean;
  onSelect: (name: string) => void;
  onNewFile: () => void;
}

export const Sidebar: React.FC<SidebarProps> = ({ items, activeName, hasProject, onSelect, onNewFile }) => (
  <div className="sidebar">
    <div className="sidebar-header">
      <span>مستكشف الملفات</span>
      <button className="new-file-btn" onClick={onNewFile} disabled={!hasProject} title="ملف جديد">➕</button>
    </div>
    <div className="sidebar-files" data-testid="file-list">
      {items.map((item) => (
        <div
          key={item.name}
          className={`sidebar-file-item ${item.name === activeName ? "active" : ""}`}
          onClick={() => onSelect(item.name)}
          data-testid={`file-${item.name}`}
        >
          <span className="file-icon">📄</span>
          <span className="file-name">
            {item.dirty && <span className="dirty-dot" title="تعديلات غير محفوظة">● </span>}
            {item.name}
          </span>
          {item.hasInput && <span className="file-badge" title="له ملف إدخال محفوظ (.in)">⌨</span>}
        </div>
      ))}
      {items.length === 0 && (
        <div className="sidebar-empty">
          {hasProject ? "لا توجد ملفات .م في المجلد، أنشئ ملفاً للبدء" : "افتح مجلد مشروع للبدء (📂 فتح مجلد)"}
        </div>
      )}
    </div>
  </div>
);
