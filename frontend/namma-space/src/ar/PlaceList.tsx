import { useId, useState } from 'react';

import type { ArPlace } from './places';

type PlaceListProps = {
    label: string;
    places: ArPlace[];
    selectedId: string | null;
    onSelect: (place: ArPlace) => void;
};

/** Searchable list of places. Plain buttons, as native pickers may not open on top of an AR session. */
export function PlaceList({ label, places, selectedId, onSelect }: PlaceListProps) {
    const id = useId();
    const [query, setQuery] = useState('');
    const words = query.toLocaleLowerCase().split(/\s+/).filter(Boolean);
    const matches = places.filter(({ poi }) => {
        const text = [poi.name, poi.category, poi.description, ...(poi.keywords ?? [])].join(' ').toLocaleLowerCase();
        return words.every((word) => text.includes(word));
    });
    const selected = places.find(({ poi }) => poi.id === selectedId);
    return (
        <div className="ns-ar-places">
            <label htmlFor={id}>{label}{selected && <strong>{selected.poi.name}</strong>}</label>
            <input id={id} type="search" value={query} placeholder="Search places" autoComplete="off" onChange={(event) => setQuery(event.target.value)} />
            <ul>
                {matches.map((place) => (
                    <li key={place.poi.id}>
                        <button type="button" aria-pressed={place.poi.id === selectedId} onClick={() => onSelect(place)}>
                            <span>{place.poi.name}</span>
                            <small>{place.poi.category}</small>
                        </button>
                    </li>
                ))}
                {!matches.length && <li className="ns-ar-empty">No place matches “{query.trim()}”.</li>}
            </ul>
        </div>
    );
}
