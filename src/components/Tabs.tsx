import React from "react";
import { baseOf, parentOf } from "../explorer/tree";
import { MeemIcon } from "../explorer/Explorer";

export interface TabItem {
  name: string;
  dirty: boolean;
  /** تبويب معاينة (اسمه مائل): يحلّ محله ما يُعاين بعده. النقر المزدوج يثبّته. */
  preview: boolean;
  /** الملف حُذف من القرص والتبويب ما زال مفتوحاً بمحتواه. */
  missing: boolean;
  /** ملف من المكتبة القياسية يُعرض للقراءة فقط. */
  readOnly?: boolean;
  /** ملف مصدري (.me): أيقونته شعار اللغة. */
  source?: boolean;
}

interface TabsProps {
  tabs: TabItem[];
  active: string | null;
  onSelect: (name: string) => void;
  onPin: (name: string) => void;
  onClose: (name: string) => void;
}

/** تبويبات الملفات المفتوحة. الاسم معزول الاتجاه؛ ومجلده يظهر بجانبه إن تكرر الاسم في تبويبين. */
export const Tabs: React.FC<TabsProps> = ({ tabs, active, onSelect, onPin, onClose }) => {
  if (tabs.length === 0) return null;
  const repeated = (name: string) => tabs.filter((t) => baseOf(t.name) === baseOf(name)).length > 1;
  return (
    <div className="editor-tabs" role="tablist" data-testid="editor-tabs">
      {tabs.map((tab) => (
        <div
          key={tab.name} role="tab" aria-selected={tab.name === active} title={tab.missing ? `${tab.name} — deleted from disk` : tab.name}
          className={["editor-tab", tab.name === active ? "active" : "", tab.preview ? "preview" : "", tab.dirty ? "dirty" : "", tab.missing ? "missing" : ""].filter(Boolean).join(" ")}
          data-testid={`tab-${tab.name}`}
          onClick={() => onSelect(tab.name)}
          onDoubleClick={() => onPin(tab.name)}
          onMouseDown={(e) => { if (e.button === 1) { e.preventDefault(); onClose(tab.name); } }}
        >
          {tab.source && <MeemIcon className="editor-tab-icon" />}
          <span className="editor-tab-name"><bdi>{baseOf(tab.name)}</bdi></span>
          {tab.readOnly && <span className="editor-tab-readonly" data-testid={`tab-readonly-${tab.name}`} title="Read-only: from the standard library">read-only</span>}
          {repeated(tab.name) && parentOf(tab.name) && <span className="editor-tab-dir"><bdi>{parentOf(tab.name)}</bdi></span>}
          <button
            className="editor-tab-close" title="Close" data-testid={`tab-close-${tab.name}`}
            onClick={(e) => { e.stopPropagation(); onClose(tab.name); }}
          ><span className="x">✕</span></button>
        </div>
      ))}
    </div>
  );
};
