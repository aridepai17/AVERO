export function HeroGraphIllustration() {
    return (
        <svg
            viewBox="0 0 520 380"
            aria-hidden="true"
            className="border-line bg-surface h-auto w-full rounded border"
        >
            <defs>
                <pattern id="avero-hero-grid" width="24" height="24" patternUnits="userSpaceOnUse">
                    <path
                        d="M 24 0 L 0 0 0 24"
                        fill="none"
                        stroke="var(--line)"
                        strokeWidth="0.75"
                        opacity="0.55"
                    />
                </pattern>
            </defs>

            <rect width="520" height="380" fill="url(#avero-hero-grid)" />

            {/* Subtle module cluster frames */}
            <rect
                x="28"
                y="32"
                width="136"
                height="216"
                rx="6"
                fill="var(--canvas)"
                stroke="var(--line)"
                strokeWidth="1"
            />
            <rect
                x="196"
                y="64"
                width="132"
                height="252"
                rx="6"
                fill="var(--canvas)"
                stroke="var(--line)"
                strokeWidth="1"
            />
            <rect
                x="360"
                y="40"
                width="132"
                height="236"
                rx="6"
                fill="var(--canvas)"
                stroke="var(--line)"
                strokeWidth="1"
            />

            {/* Background dependency edges */}
            <path
                d="M 140 74 C 172 74, 184 106, 216 106"
                fill="none"
                stroke="var(--edge)"
                strokeWidth="1.25"
                opacity="0.45"
            />
            <path
                d="M 140 206 C 172 206, 184 268, 216 268"
                fill="none"
                stroke="var(--edge)"
                strokeWidth="1.25"
                opacity="0.45"
            />
            <path
                d="M 308 106 C 336 106, 348 82, 378 82"
                fill="none"
                stroke="var(--edge)"
                strokeWidth="1.25"
                opacity="0.45"
            />
            <path
                d="M 308 268 C 338 268, 348 232, 378 232"
                fill="none"
                stroke="var(--edge)"
                strokeWidth="1.25"
                opacity="0.45"
            />

            {/* Incoming edges into the selected node */}
            <path
                d="M 140 140 C 176 140, 184 186, 214 186"
                fill="none"
                stroke="var(--incoming)"
                strokeWidth="1.75"
            />
            <path
                d="M 140 206 C 178 206, 186 192, 214 192"
                fill="none"
                stroke="var(--incoming)"
                strokeWidth="1.75"
            />

            {/* Outgoing edges from the selected node */}
            <path
                d="M 310 186 C 342 186, 350 156, 378 156"
                fill="none"
                stroke="var(--outgoing)"
                strokeWidth="1.75"
            />
            <path
                d="M 310 192 C 342 192, 350 232, 378 232"
                fill="none"
                stroke="var(--outgoing)"
                strokeWidth="1.75"
            />

            {/* Left column nodes (importers / entrypoints) */}
            <g>
                <rect
                    x="44"
                    y="58"
                    width="96"
                    height="32"
                    rx="4"
                    fill="var(--surface)"
                    stroke="var(--line)"
                />
                <circle cx="58" cy="74" r="3.5" fill="var(--kind-1)" />
                <rect x="70" y="71" width="52" height="6" rx="2" fill="var(--raised)" />
            </g>
            <g>
                <rect
                    x="44"
                    y="124"
                    width="96"
                    height="32"
                    rx="4"
                    fill="var(--surface)"
                    stroke="var(--incoming)"
                    strokeWidth="1.25"
                />
                <circle cx="58" cy="140" r="3.5" fill="var(--incoming)" />
                <rect x="70" y="137" width="46" height="6" rx="2" fill="var(--raised)" />
            </g>
            <g>
                <rect
                    x="44"
                    y="190"
                    width="96"
                    height="32"
                    rx="4"
                    fill="var(--surface)"
                    stroke="var(--incoming)"
                    strokeWidth="1.25"
                />
                <circle cx="58" cy="206" r="3.5" fill="var(--incoming)" />
                <rect x="70" y="203" width="56" height="6" rx="2" fill="var(--raised)" />
            </g>

            {/* Center column nodes, including the active focus node */}
            <g>
                <rect
                    x="214"
                    y="90"
                    width="96"
                    height="32"
                    rx="4"
                    fill="var(--surface)"
                    stroke="var(--line)"
                />
                <circle cx="228" cy="106" r="3.5" fill="var(--kind-2)" />
                <rect x="240" y="103" width="48" height="6" rx="2" fill="var(--raised)" />
            </g>
            <g>
                <rect
                    x="214"
                    y="170"
                    width="96"
                    height="36"
                    rx="4"
                    fill="var(--surface)"
                    stroke="var(--accent)"
                    strokeWidth="1.75"
                />
                <circle cx="228" cy="188" r="4" fill="var(--accent)" />
                <rect x="240" y="183" width="54" height="5" rx="2" fill="var(--fg)" opacity="0.8" />
                <rect
                    x="240"
                    y="191"
                    width="34"
                    height="4"
                    rx="1.5"
                    fill="var(--fg-muted)"
                    opacity="0.55"
                />
            </g>
            <g>
                <rect
                    x="214"
                    y="252"
                    width="96"
                    height="32"
                    rx="4"
                    fill="var(--surface)"
                    stroke="var(--line)"
                />
                <circle cx="228" cy="268" r="3.5" fill="var(--kind-4)" />
                <rect x="240" y="265" width="44" height="6" rx="2" fill="var(--raised)" />
            </g>

            {/* Right column nodes (dependencies) */}
            <g>
                <rect
                    x="378"
                    y="66"
                    width="96"
                    height="32"
                    rx="4"
                    fill="var(--surface)"
                    stroke="var(--line)"
                />
                <circle cx="392" cy="82" r="3.5" fill="var(--kind-3)" />
                <rect x="404" y="79" width="50" height="6" rx="2" fill="var(--raised)" />
            </g>
            <g>
                <rect
                    x="378"
                    y="140"
                    width="96"
                    height="32"
                    rx="4"
                    fill="var(--surface)"
                    stroke="var(--outgoing)"
                    strokeWidth="1.25"
                />
                <circle cx="392" cy="156" r="3.5" fill="var(--outgoing)" />
                <rect x="404" y="153" width="46" height="6" rx="2" fill="var(--raised)" />
            </g>
            <g>
                <rect
                    x="378"
                    y="216"
                    width="96"
                    height="32"
                    rx="4"
                    fill="var(--surface)"
                    stroke="var(--outgoing)"
                    strokeWidth="1.25"
                />
                <circle cx="392" cy="232" r="3.5" fill="var(--outgoing)" />
                <rect x="404" y="229" width="54" height="6" rx="2" fill="var(--raised)" />
            </g>

            {/* Bottom structural metrics bar */}
            <line x1="28" y1="336" x2="492" y2="336" stroke="var(--line)" strokeWidth="1" />
            <circle cx="36" cy="356" r="3.5" fill="var(--incoming)" />
            <rect x="46" y="353" width="44" height="6" rx="2" fill="var(--raised)" />
            <circle cx="110" cy="356" r="3.5" fill="var(--outgoing)" />
            <rect x="120" y="353" width="44" height="6" rx="2" fill="var(--raised)" />
            <circle cx="184" cy="356" r="3.5" fill="var(--kind-1)" />
            <rect x="194" y="353" width="38" height="6" rx="2" fill="var(--raised)" />
            <circle cx="252" cy="356" r="3.5" fill="var(--kind-4)" />
            <rect x="262" y="353" width="38" height="6" rx="2" fill="var(--raised)" />
        </svg>
    );
}

export function WhatItDoesIllustration() {
    return (
        <svg
            viewBox="0 0 500 320"
            aria-hidden="true"
            className="border-line bg-surface h-auto w-full rounded border"
        >
            {/* Left panel: directory / role rail representation */}
            <rect
                x="24"
                y="24"
                width="144"
                height="272"
                rx="4"
                fill="var(--canvas)"
                stroke="var(--line)"
            />
            {[
                { y: 44, w: 68, color: 'var(--kind-1)', active: false },
                { y: 76, w: 82, color: 'var(--accent)', active: true },
                { y: 108, w: 58, color: 'var(--kind-2)', active: false },
                { y: 140, w: 74, color: 'var(--kind-3)', active: false },
                { y: 172, w: 64, color: 'var(--kind-4)', active: false },
                { y: 204, w: 52, color: 'var(--fg-muted)', active: false },
            ].map((row) => (
                <g key={row.y}>
                    {row.active && (
                        <rect
                            x="32"
                            y={row.y - 8}
                            width="128"
                            height="22"
                            rx="3"
                            fill="var(--raised)"
                        />
                    )}
                    <circle cx="44" cy={row.y + 3} r="3" fill={row.color} />
                    <rect
                        x="54"
                        y={row.y}
                        width={row.w}
                        height="6"
                        rx="2"
                        fill={row.active ? 'var(--fg)' : 'var(--fg-muted)'}
                        opacity={row.active ? 0.8 : 0.4}
                    />
                </g>
            ))}

            {/* Right panel: multi-hop walk & route table schematic */}
            <rect
                x="188"
                y="24"
                width="288"
                height="168"
                rx="4"
                fill="var(--canvas)"
                stroke="var(--line)"
            />
            {/* Hop 0 -> Hop 1 -> Hop 2 */}
            <line x1="256" y1="108" x2="314" y2="74" stroke="var(--outgoing)" strokeWidth="1.5" />
            <line x1="256" y1="108" x2="314" y2="142" stroke="var(--outgoing)" strokeWidth="1.5" />
            <line
                x1="354"
                y1="74"
                x2="412"
                y2="58"
                stroke="var(--outgoing)"
                strokeWidth="1.25"
                strokeDasharray="3 3"
            />
            <line
                x1="354"
                y1="74"
                x2="412"
                y2="94"
                stroke="var(--outgoing)"
                strokeWidth="1.25"
                strokeDasharray="3 3"
            />
            <line
                x1="354"
                y1="142"
                x2="412"
                y2="142"
                stroke="var(--outgoing)"
                strokeWidth="1.25"
                strokeDasharray="3 3"
            />

            <rect
                x="212"
                y="94"
                width="44"
                height="28"
                rx="4"
                fill="var(--surface)"
                stroke="var(--accent)"
                strokeWidth="1.75"
            />
            <rect
                x="314"
                y="60"
                width="40"
                height="28"
                rx="4"
                fill="var(--surface)"
                stroke="var(--outgoing)"
            />
            <rect
                x="314"
                y="128"
                width="40"
                height="28"
                rx="4"
                fill="var(--surface)"
                stroke="var(--outgoing)"
            />
            <rect
                x="412"
                y="46"
                width="40"
                height="24"
                rx="4"
                fill="var(--surface)"
                stroke="var(--line)"
            />
            <rect
                x="412"
                y="82"
                width="40"
                height="24"
                rx="4"
                fill="var(--surface)"
                stroke="var(--line)"
            />
            <rect
                x="412"
                y="130"
                width="40"
                height="24"
                rx="4"
                fill="var(--surface)"
                stroke="var(--line)"
            />

            {/* Bottom-right panel: structured rows (routes / graph facts) */}
            <rect
                x="188"
                y="208"
                width="288"
                height="88"
                rx="4"
                fill="var(--canvas)"
                stroke="var(--line)"
            />
            {[226, 248, 270].map((y, idx) => (
                <g key={y}>
                    <rect
                        x="204"
                        y={y}
                        width="28"
                        height="8"
                        rx="2"
                        fill={idx === 0 ? 'var(--incoming)' : 'var(--accent)'}
                        opacity="0.85"
                    />
                    <rect x="244" y={y + 1} width="124" height="6" rx="2" fill="var(--raised)" />
                    <rect x="388" y={y + 1} width="68" height="6" rx="2" fill="var(--raised)" />
                </g>
            ))}
        </svg>
    );
}

export function HowItWorksIllustration() {
    return (
        <svg
            viewBox="0 0 500 300"
            aria-hidden="true"
            className="border-line bg-surface h-auto w-full rounded border"
        >
            {/* Stage 1: Immutable commit snapshot */}
            <rect
                x="24"
                y="44"
                width="124"
                height="212"
                rx="4"
                fill="var(--canvas)"
                stroke="var(--line)"
            />
            <rect
                x="42"
                y="66"
                width="88"
                height="26"
                rx="3"
                fill="var(--surface)"
                stroke="var(--accent)"
            />
            <circle cx="54" cy="79" r="3" fill="var(--accent)" />
            <rect x="64" y="76" width="52" height="6" rx="2" fill="var(--raised)" />

            {[112, 144, 176, 208].map((y, idx) => (
                <g key={y}>
                    <rect
                        x="42"
                        y={y}
                        width="88"
                        height="22"
                        rx="3"
                        fill="var(--surface)"
                        stroke="var(--line)"
                    />
                    <rect
                        x="52"
                        y={y + 8}
                        width={44 + (idx % 3) * 10}
                        height="5"
                        rx="1.5"
                        fill="var(--raised)"
                    />
                </g>
            ))}

            {/* Connector 1 -> 2 */}
            <line x1="148" y1="150" x2="188" y2="150" stroke="var(--edge)" strokeWidth="1.5" />
            <polygon points="188,146 196,150 188,154" fill="var(--edge)" />

            {/* Stage 2: AST & import resolution */}
            <rect
                x="196"
                y="44"
                width="124"
                height="212"
                rx="4"
                fill="var(--canvas)"
                stroke="var(--line)"
            />
            <line x1="234" y1="88" x2="234" y2="214" stroke="var(--line)" strokeWidth="1.25" />
            <line x1="234" y1="112" x2="258" y2="112" stroke="var(--incoming)" strokeWidth="1.5" />
            <line x1="234" y1="152" x2="258" y2="152" stroke="var(--outgoing)" strokeWidth="1.5" />
            <line x1="234" y1="192" x2="258" y2="192" stroke="var(--kind-1)" strokeWidth="1.5" />

            <circle cx="234" cy="82" r="5" fill="var(--accent)" />
            <rect
                x="258"
                y="101"
                width="46"
                height="22"
                rx="3"
                fill="var(--surface)"
                stroke="var(--incoming)"
            />
            <rect
                x="258"
                y="141"
                width="46"
                height="22"
                rx="3"
                fill="var(--surface)"
                stroke="var(--outgoing)"
            />
            <rect
                x="258"
                y="181"
                width="46"
                height="22"
                rx="3"
                fill="var(--surface)"
                stroke="var(--kind-1)"
            />

            {/* Connector 2 -> 3 */}
            <line x1="320" y1="150" x2="360" y2="150" stroke="var(--edge)" strokeWidth="1.5" />
            <polygon points="360,146 368,150 360,154" fill="var(--edge)" />

            {/* Stage 3: Stored graph & grounded answers */}
            <rect
                x="368"
                y="44"
                width="108"
                height="212"
                rx="4"
                fill="var(--canvas)"
                stroke="var(--line)"
            />
            <line x1="422" y1="88" x2="398" y2="132" stroke="var(--edge)" strokeWidth="1.25" />
            <line x1="422" y1="88" x2="446" y2="132" stroke="var(--edge)" strokeWidth="1.25" />
            <line x1="398" y1="132" x2="422" y2="174" stroke="var(--accent)" strokeWidth="1.5" />
            <line x1="446" y1="132" x2="422" y2="174" stroke="var(--accent)" strokeWidth="1.5" />

            <circle
                cx="422"
                cy="88"
                r="7"
                fill="var(--surface)"
                stroke="var(--kind-2)"
                strokeWidth="1.5"
            />
            <circle
                cx="398"
                cy="132"
                r="7"
                fill="var(--surface)"
                stroke="var(--incoming)"
                strokeWidth="1.5"
            />
            <circle
                cx="446"
                cy="132"
                r="7"
                fill="var(--surface)"
                stroke="var(--outgoing)"
                strokeWidth="1.5"
            />
            <circle cx="422" cy="174" r="8" fill="var(--accent)" />

            <rect x="386" y="206" width="72" height="6" rx="2" fill="var(--raised)" />
            <rect x="386" y="220" width="54" height="6" rx="2" fill="var(--raised)" />
        </svg>
    );
}
