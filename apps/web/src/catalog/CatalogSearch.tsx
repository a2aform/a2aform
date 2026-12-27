import React, { useId, useState } from "react";
import { useI18n } from "../i18n";
import { Button } from "../ui";
import { IconSearch } from "../ui/Icons";
import type { SearchSuggestion } from "./search";

interface CatalogSearchProps {
  home?: boolean;
  query: string;
  onChange: (value: string) => void;
  onSearch: () => void;
  suggestions: SearchSuggestion[];
  onSelect: (id: string) => void;
}

export function CatalogSearch({
  home, query, onChange, onSearch, suggestions, onSelect,
}: CatalogSearchProps) {
  const { t } = useI18n();
  const listId = useId();
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const expanded = open && suggestions.length > 0;
  const selected = expanded ? suggestions[active] : undefined;

  function close() {
    setActive(-1);
    setOpen(false);
  }

  return (
    <form
      className="a2a-search-bar"
      role="search"
      aria-label={t("catalog.search.label")}
      onSubmit={(event) => {
        event.preventDefault();
        close();
        onSearch();
      }}
    >
      <IconSearch size={21} className="a2a-search-symbol" />
      <input
        type="search"
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={expanded}
        aria-controls={expanded ? listId : undefined}
        aria-activedescendant={selected ? listId + "-" + active : undefined}
        data-testid={home ? "home-search-input" : "catalog-search-input"}
        className="a2a-search-input"
        aria-label={t("catalog.search.label")}
        placeholder={t("catalog.home.searchPlaceholder")}
        autoComplete="off"
        value={query}
        onChange={(event) => {
          onChange(event.target.value);
          setOpen(true);
          setActive(-1);
        }}
        onFocus={() => setOpen(true)}
        onClick={() => setOpen(true)}
        onBlur={close}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key === "Escape" && expanded) {
            event.preventDefault();
            close();
          } else if (event.key === "Enter" && selected) {
            event.preventDefault();
            close();
            onSelect(selected.id);
          } else if (suggestions.length && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
            event.preventDefault();
            setOpen(true);
            const count = suggestions.length;
            const next = event.key === "ArrowDown" ? (active + 1) % count : (active <= 0 ? count : active) - 1;
            setActive(next);
            requestAnimationFrame(() => {
              document.getElementById(listId + "-" + next)?.scrollIntoView({ block: "nearest" });
            });
          }
        }}
      />
      <Button type="submit" variant="primary" data-testid={home ? "home-search-submit" : "catalog-search-btn"}>
        {t("catalog.home.searchAction")}
      </Button>
      {expanded && (
        <div id={listId} className="a2a-suggestions-box" role="listbox" aria-label={t("catalog.search.suggestions")}>
          {suggestions.map((item, index) => (
            <div
              key={item.id}
              role="option"
              id={listId + "-" + index}
              aria-selected={index === active}
              className="a2a-suggestion-item"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                close();
                onSelect(item.id);
              }}
            >
              <strong>{item.label}</strong>
              <span className="a2a-small">
                {t(`catalog.country.${item.country}`)} · {t(`catalog.kind.${item.kind}`)}
              </span>
            </div>
          ))}
        </div>
      )}
    </form>
  );
}
