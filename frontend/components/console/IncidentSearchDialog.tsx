"use client";

import { useState } from "react";
import Dialog, { CloseButton } from "./Dialog";

interface Props {
  open: boolean;
  onClose: () => void;
  query: string;
  onSearch: (query: string) => void;
  suggestions: string[];
}

export default function IncidentSearchDialog({ open, onClose, ...rest }: Props) {
  return (
    <Dialog open={open} onClose={onClose} label="Search incidents" className="w-[358px]">
      <SearchForm onClose={onClose} {...rest} />
    </Dialog>
  );
}

function SearchForm({ onClose, query, onSearch, suggestions }: Omit<Props, "open">) {
  const [text, setText] = useState(query);
  const apply = (value: string) => {
    onSearch(value.trim());
    onClose();
  };
  return (
    <form
      className="relative p-5"
      onSubmit={(e) => {
        e.preventDefault();
        apply(text);
      }}
    >
      <CloseButton onClick={onClose} />
      <h2 className="pr-14 text-[21px] font-semibold leading-[30px]">Search incidents</h2>
      <p className="mt-2 text-xs leading-[18px] text-ui-muted">Incident ID, camera, zone or note. Searches the incidents loaded on the page.</p>
      <div className="mt-3.5 flex gap-2">
        <input
          data-autofocus
          type="search"
          value={text}
          onChange={(e) => setText(e.target.value)}
          aria-label="Search text"
          data-testid="search-input"
          className="h-11 min-w-0 flex-1 rounded-md bg-ui-control px-3 text-base font-medium sm:text-[13px]"
        />
        <button type="submit" className="h-11 rounded-md bg-ui-solid px-4 text-[13px] font-semibold text-ui-on-solid transition-[filter] hover:brightness-110">
          Search
        </button>
      </div>
      {suggestions.length > 0 && (
        <ul className="mt-2 space-y-2" aria-label="Suggestions">
          {suggestions.map((s) => (
            <li key={s}>
              <button type="button" onClick={() => apply(s)} className="h-11 w-full truncate rounded-md bg-ui-control px-3 text-left text-[13px] font-medium transition-colors hover:bg-ui-control-hover">
                {s}
              </button>
            </li>
          ))}
        </ul>
      )}
      <button
        type="button"
        onClick={() => apply("")}
        disabled={!query && !text}
        className="mt-4 h-11 min-w-[136px] rounded-md bg-ui-control px-3 text-left text-[13px] font-medium transition-colors hover:bg-ui-control-hover disabled:opacity-50"
      >
        Clear search
      </button>
    </form>
  );
}
