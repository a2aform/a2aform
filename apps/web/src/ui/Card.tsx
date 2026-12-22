import React from "react";
import type { CardProps } from "./types";

export function Card({
  title,
  subtitle,
  muted = false,
  actions,
  children,
  id,
}: CardProps): React.ReactElement {
  return (
    <section
      id={id}
      className={muted ? "a2a-card a2a-card-muted" : "a2a-card"}
    >
      {title || actions ? (
        <div className="a2a-row-between">
          <div className="a2a-stack" style={{ gap: "4px" }}>
            {title ? <h2>{title}</h2> : null}
            {subtitle ? <p className="a2a-small">{subtitle}</p> : null}
          </div>
          {actions ? <div className="a2a-row">{actions}</div> : null}
        </div>
      ) : null}
      {children}
    </section>
  );
}
