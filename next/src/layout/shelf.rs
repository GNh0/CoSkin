use super::*;

pub fn draw(c: &mut Canvas, s: &mut Studio, [w, h, pad, foot]: Box2) -> Box2 {
    let right = w - pad;
    let top = pad + 111.;
    let bottom = h - foot;
    let cols = if w >= 1110. { 3 } else { 2 };
    let rows = ((bottom - top - 6.) / 60.).floor().max(1.) as usize;
    let capacity = rows * cols;
    let Some(book) = &mut s.shelf else {
        return [0.; 4];
    };
    book.capacity = capacity;
    book.start = book.start / capacity * capacity;
    let start = book.start;
    let count = book.selected.len();
    let page = book
        .selected
        .iter()
        .skip(start)
        .take(capacity)
        .copied()
        .collect::<Vec<_>>();
    let active = book.entries.len();
    let query = book.query.clone();
    let has_query = !query.is_empty();
    c.fill([0., 0., w, top], 0., PAPER, 255);
    c.text([pad, pad, 160., 34.], "테마 보관함", INK, 21, true, DT_LEFT);
    c.text(
        [pad + 133., pad + 1., w - 2. * pad - 250., 34.],
        "이름, 그룹, 태그로 검색",
        MUTED,
        13,
        false,
        DT_LEFT,
    );
    button(
        c,
        s,
        Action::Return,
        [right - 96., pad, 96., 34.],
        "← 편집으로",
    );
    let field = [pad, pad + 50., w - 2. * pad - 152., 42.];
    c.fill(
        field,
        10.,
        if s.focus.is_none() { 0x909fde } else { LINE },
        255,
    );
    c.fill(inset(field, 1.), 9., WHITE, 255);
    let x = field[0] + 21.;
    let y = field[1] + 20.;
    c.fill([x - 7., y - 7., 14., 14.], 7., MUTED, 255);
    c.fill([x - 5.5, y - 5.5, 11., 11.], 5.5, WHITE, 255);
    c.stroke(&[[x + 5., y + 5.], [x + 10., y + 10.]], 1.7, MUTED);
    if has_query {
        button(
            c,
            s,
            Action::Clear,
            [field[0] + field[2] - 72., field[1] + 4., 67., 34.],
            "지우기",
        );
    }
    let current = [right - 139., field[1], 139., 42.];
    c.fill(current, 10., 0xe3e8f8, 255);
    button(c, s, Action::Library, current, "적용 중인 테마 열기");
    let gap = 24.;
    let col = (w - pad * 2. - gap * (cols - 1) as f32) / cols as f32;
    let dy = (bottom - top - 6.) / rows as f32;
    if page.is_empty() {
        c.text(
            [pad, top, w - 2. * pad, bottom - top],
            if active == 0 {
                "보관함에 저장한 테마가 없습니다."
            } else {
                "검색 결과가 없습니다."
            },
            MUTED,
            15,
            false,
            DT_CENTER,
        )
    }
    for (i, id) in page.into_iter().enumerate() {
        let x = pad + (i % cols) as f32 * (col + gap);
        let y = top + dy * (i / cols) as f32;
        let area = [x, y + 4., col, dy - 8.];
        if s.shelf.as_ref().unwrap().entries[id].applied.is_some() {
            c.fill(area, 8., 0xf0f3fc, 255);
        }
        let hot = control(c, s, Action::Choose(id), area);
        let t = &s.shelf.as_ref().unwrap().entries[id];
        let mid = y + dy * 0.5;
        c.fill([x, y + dy - 1., col, 1.], 0., LINE, 255);
        let [base, accent] = t.colors.unwrap_or([LINE, PAPER]);
        c.fill([x + 10., mid - 15., 32., 30.], 8., LINE, 255);
        c.fill([x + 11., mid - 14., 30., 28.], 7., base, 255);
        c.fill([x + 22., mid - 8., 14., 16.], 4., accent, 255);
        let tx = x + 53.;
        c.text(
            [tx, mid - 22., col - 112., 24.],
            &t.name,
            if hot { INDIGO } else { INK },
            15,
            true,
            DT_LEFT,
        );
        c.text(
            [tx, mid + 2., col - 112., 20.],
            &t.subtitle(&query),
            MUTED,
            12,
            false,
            DT_LEFT,
        );
        if t.star {
            c.text(
                [x + col - 61., mid - 13., 29., 26.],
                "★",
                0xa57024,
                15,
                true,
                DT_CENTER,
            );
        }
        let end = x + col - 18.;
        c.stroke(
            &[[end - 3., mid - 5.], [end + 2., mid], [end - 3., mid + 5.]],
            1.4,
            if hot { INDIGO } else { 0x9da6b8 },
        );
    }
    c.fill([0., bottom, w, 1.], 0., LINE, 255);
    let y = bottom + foot * 0.5 - 19.;
    let hint = if has_query {
        format!("{active}개 중 {count}개")
    } else {
        format!("테마 {active}개")
    };
    c.text(
        [pad, y, w - 2. * pad - 235., 38.],
        &format!("{hint}    ·    최신 버전을 사본으로 엽니다."),
        MUTED,
        13,
        false,
        DT_LEFT,
    );
    if count > capacity {
        let x = right - 207.;
        for (dir, enabled, label, dx) in [
            (false, start > 0, "이전", 0.),
            (true, start + capacity < count, "다음", 143.),
        ] {
            let area = [x + dx, y, 64., 38.];
            if enabled {
                c.fill(area, 8., PAPER, 255);
                button(c, s, Action::Page(dir), area, label)
            } else {
                c.text(area, label, 0x878ea1, 13, false, DT_CENTER)
            }
        }
        c.text(
            [x + 64., y, 79., 38.],
            &format!("{} / {}", start / capacity + 1, count.div_ceil(capacity)),
            INK,
            13,
            true,
            DT_CENTER,
        );
    }
    [
        field[0] + 44.,
        field[1] + 10.,
        field[2] - if has_query { 119. } else { 56. },
        23.,
    ]
}
