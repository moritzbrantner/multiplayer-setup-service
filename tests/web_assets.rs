use std::fs;
use std::path::PathBuf;

fn repo_file(path: &str) -> String {
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    fs::read_to_string(root.join(path)).expect("repository asset should be readable")
}

fn web_file(name: &str) -> String {
    repo_file(&format!("web/{name}"))
}

#[test]
fn peer_session_exposes_reliable_and_realtime_channels() {
    let source = web_file("session.ts");
    assert!(source.contains("createDataChannel(\"reliable\""));
    assert!(source.contains("createDataChannel(\"realtime\""));
    assert!(source.contains("maxRetransmits: 0"));
    assert!(source.contains("peer-to-peer-ready"));
}

#[test]
fn lobby_session_supports_mesh_and_host_topologies() {
    let entrypoint = web_file("lobby-session.ts");
    assert!(entrypoint.contains("ResilientLobbySession as LobbySession"));
    assert!(entrypoint.contains("./resilient-lobby-session.js"));

    let source = web_file("resilient-lobby-session.ts");
    assert!(source.contains("topology === \"mesh\""));
    assert!(source.contains("topology === \"host\""));
    assert!(source.contains("createDataChannel(\"reliable\""));
    assert!(source.contains("createDataChannel(\"realtime\""));
    assert!(source.contains("maxRetransmits: 0"));
    assert!(source.contains("JSON.stringify({ type: \"signal\", to, payload })"));
    assert!(source.contains("restartIce()"));
    assert!(source.contains("iceRestart: true"));
}

#[test]
fn games_share_the_peer_session_transport() {
    let tic_tac_toe = web_file("tic-tac-toe.ts");
    let pong = web_file("pong.ts");

    assert!(tic_tac_toe.contains("./session.js"));
    assert!(tic_tac_toe.contains("sendReliable"));
    assert!(pong.contains("./session.js"));
    assert!(pong.contains("sendRealtime"));
    assert!(pong.contains("sendReliable"));
}

#[test]
fn demo_lobbies_share_invites_chat_and_latency_telemetry() {
    let experience = web_file("lobby-experience.ts");
    assert!(experience.contains("multiplayer-lobby-chat-v1"));
    assert!(experience.contains("multiplayer-lobby-ping-v1"));
    assert!(experience.contains("navigator.share"));
    assert!(experience.contains("searchParams.set(\"join\", \"1\")"));

    for script in ["pong.ts", "tic-tac-toe.ts", "card-game.ts", "arena.ts"] {
        assert!(web_file(script).contains("./lobby-experience.js"));
    }
    for page in [
        "pong.html",
        "tic-tac-toe.html",
        "card-game.html",
        "arena.html",
    ] {
        let source = web_file(page);
        assert!(source.contains("data-lobby-chat-form"));
        assert!(source.contains("data-lobby-share"));
        assert!(source.contains("data-lobby-latency"));
    }
    assert!(web_file("pong.html").matches("data-lobby-latency").count() >= 2);
}

#[test]
fn input_arena_transmits_commands_and_delegates_deterministic_calculation() {
    let arena = web_file("arena.ts");
    let model = web_file("arena-model.ts");

    assert!(arena.contains("./lobby-session.js"));
    assert!(arena.contains("./arena-model.js"));
    assert!(arena.contains("type: \"step\""));
    assert!(arena.contains("broadcastReliable"));
    assert!(arena.contains("applyStepToState"));

    assert!(model.contains("const STEP_DISTANCE = 12"));
    assert!(model.contains("current.x + message.dx * STEP_DISTANCE"));
    assert!(model.contains("current.y + message.dy * STEP_DISTANCE"));
    assert!(model.contains("Math.abs(message.dx) + Math.abs(message.dy) === 1"));
    assert!(model.contains("snapshot.seq < previous"));
}

#[test]
fn pages_explainer_documents_the_actual_multiplayer_boundary() {
    let index = web_file("index.html");
    let explainer = web_file("explainer.ts");

    assert!(index.contains("id=\"mechanism\""));
    assert!(index.contains("id=\"ownership\""));
    assert!(index.contains("Thin control plane"));
    assert!(index.contains("Direct data plane"));
    assert!(index.contains("Optional content plane"));
    assert!(index.contains("Infrastructure, not game authority."));
    assert!(index.contains("WebRTC DataChannel after setup"));
    assert!(index.contains("data-topology=\"mesh\""));
    assert!(index.contains("data-topology=\"host\""));
    assert!(index.contains("max=\"16\""));
    assert!(index.contains("id=\"messages\""));
    assert!(index.contains("./explainer.css"));
    assert!(index.contains("./explainer.js"));

    assert!(explainer.contains("TURN may relay"));
    assert!(explainer.contains("import { topologyEdgeCount } from \"./arena-model.js\""));
    assert!(explainer.contains("topologyEdgeCount(topology, count)"));
    assert!(explainer.contains("localStorage.setItem(\"multiplayer-setup-endpoint\""));
    assert!(explainer.contains("url.searchParams.set(\"api\", endpoint)"));
}

#[test]
fn pages_client_code_components_show_supported_browser_apis() {
    let index = web_file("index.html");
    let components = web_file("client-code-components.ts");
    let styles = web_file("client-code-components.css");

    assert!(index.contains("id=\"client-code\""));
    assert!(index.contains("<client-code-gallery>"));
    assert!(index.contains("Static client modules"));
    assert!(index.contains("./client-code-components.css"));
    assert!(index.contains("./client-code-components.js"));

    assert!(components.contains("import { PeerSession } from \"./session.js\""));
    assert!(components.contains("import { LobbySession } from \"./lobby-session.js\""));
    assert!(components.contains("ContentSeederDiscovery"));
    assert!(components.contains("contentSharing: true"));
    assert!(components.contains("customElements.define(\"client-code-example\""));
    assert!(components.contains("customElements.define(\"client-code-gallery\""));
    assert!(styles.contains(".client-code-gallery"));
    assert!(styles.contains(".client-code-shell"));
}

#[test]
fn demo_pages_are_static_and_locally_linked() {
    let index = web_file("index.html");
    assert!(index.contains("./tic-tac-toe.html"));
    assert!(index.contains("./pong.html"));
    assert!(index.contains("./arena.html"));
    assert!(!index.contains("/demo/"));
}

#[test]
fn pages_workflow_is_read_only_until_deploy_and_publishes_only_web_assets() {
    let workflow = repo_file(".github/workflows/pages.yml");
    assert!(workflow.contains("permissions:\n  contents: read"));
    assert!(workflow.contains("path: web"));
    assert!(workflow.contains("pages: write"));
    assert!(workflow.contains("id-token: write"));
    for action in [
        "actions/configure-pages",
        "actions/upload-pages-artifact",
        "actions/deploy-pages",
    ] {
        assert_pinned_to_commit_sha(&workflow, action);
    }
}

/// Asserts every `uses:` of `action` is pinned to a full 40-hex commit SHA.
/// The specific SHA is owned by Renovate, so it is deliberately not asserted.
fn assert_pinned_to_commit_sha(workflow: &str, action: &str) {
    let needle = format!("uses: {action}@");
    let refs: Vec<&str> = workflow
        .match_indices(&needle)
        .map(|(start, _)| {
            let rest = &workflow[start + needle.len()..];
            rest.split(char::is_whitespace).next().unwrap_or("")
        })
        .collect();
    assert!(!refs.is_empty(), "{action} must be used by the workflow");
    for git_ref in refs {
        assert!(
            git_ref.len() == 40 && git_ref.chars().all(|c| c.is_ascii_hexdigit()),
            "{action} must be pinned to a full commit SHA, found `{git_ref}`"
        );
    }
}
