import React from "react";
import { useI18n } from "../i18n";
import type { DiffTableProps } from "./types";

export function DiffTable({
  rows,
  selectable = false,
  onToggleRow,
  currentHeader,
  incomingHeader,
  fieldHeader,
  selectHeader,
}: DiffTableProps): React.ReactElement {
  const { t } = useI18n();

  return (
    <div className="a2a-table-wrap">
      <table className="a2a-table">
        <thead>
          <tr>
            {selectable ? <th>{selectHeader ?? t("paste.colSelect")}</th> : null}
            <th>{fieldHeader}</th>
            <th>{currentHeader}</th>
            <th>{incomingHeader}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.key}>
              {selectable ? (
                <td>
                  <input
                    type="checkbox"
                    checked={row.selected}
                    aria-label={`${row.label}: ${row.incomingValue}`}
                    onChange={(e) => onToggleRow?.(row.key, e.target.checked)}
                    style={{ width: "20px", height: "20px", cursor: "pointer" }}
                  />
                </td>
              ) : null}
              <td>
                <strong>{row.label}</strong>
              </td>
              <td className="a2a-mono">{row.currentValue || t("common.none")}</td>
              <td className="a2a-mono">{row.incomingValue || t("common.none")}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
