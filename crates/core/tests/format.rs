//! The formatter must be idempotent and must not change what a schema means.

use serde_json::Value;

/// The model as JSON without positions, so formatted and original text compare equal.
fn meaning(src: &str) -> Value {
    fn strip(v: &mut Value) {
        match v {
            Value::Object(map) => {
                map.retain(|k, _| !matches!(k.as_str(), "span" | "name_span" | "line" | "col"));
                map.values_mut().for_each(strip);
            }
            Value::Array(items) => items.iter_mut().for_each(strip),
            _ => {}
        }
    }
    let mut v = serde_json::to_value(schematic_core::parse(src)).unwrap();
    strip(&mut v);
    v
}

fn sources() -> Vec<(String, String)> {
    let root = concat!(env!("CARGO_MANIFEST_DIR"), "/../..");
    let mut out = Vec::new();
    for entry in std::fs::read_dir(format!("{root}/spec/examples")).unwrap() {
        let path = entry.unwrap().path();
        out.push((path.display().to_string(), std::fs::read_to_string(&path).unwrap()));
    }
    for doc in ["docs/writing-schemas.md", "spec/language.md"] {
        let text = std::fs::read_to_string(format!("{root}/{doc}")).unwrap();
        for (i, block) in text.split("```schm\n").skip(1).enumerate() {
            out.push((format!("{doc} block {i}"), block[..block.find("\n```").unwrap()].to_string()));
        }
    }
    out
}

#[test]
fn formatting_keeps_meaning_and_is_idempotent() {
    for (name, src) in sources() {
        let once = schematic_core::format::format(&src).unwrap_or_else(|d| panic!("{name}: {d:?}"));
        let twice = schematic_core::format::format(&once).unwrap();
        assert_eq!(once, twice, "{name}: not idempotent");
        assert_eq!(meaning(&src), meaning(&once), "{name}: meaning changed:\n{once}");
    }
}

#[test]
fn examples_are_already_formatted() {
    for (name, src) in sources().into_iter().filter(|(n, _)| n.ends_with(".schm")) {
        let formatted = schematic_core::format::format(&src).unwrap();
        assert_eq!(src, formatted, "{name} is not formatted");
    }
}

#[test]
fn messy_input() {
    let src = "postgres   main{table users[color:#fff]{id bigserial[pk]\nemail varchar( 255 )[unique,not null,note:'''\n   Line one.\n   Line two.\n   ''']}}\nref:main.users.id<main.users.id";
    let out = schematic_core::format::format(src).unwrap();
    assert_eq!(
        out,
        "postgres main {\n  table users [color: #fff] {\n    id bigserial [pk]\n    email varchar(255) [unique, not null, note: '''\n      Line one.\n      Line two.\n    ''']\n  }\n}\nref: main.users.id < main.users.id\n"
    );
    assert_eq!(meaning(src), meaning(&out));
}
