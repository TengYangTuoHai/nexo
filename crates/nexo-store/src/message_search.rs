use crate::{Store, StoreError};
use nexo_proto::entities::{ContentBlock, MessageContent};
use nexo_proto::message_search::{MessageSearchHit, SearchMessage};
use rusqlite::{Connection, OpenFlags, OptionalExtension, params};
use std::path::Path;
use std::sync::TryLockError;
use std::time::{Duration, Instant};

const MAX_BODY_CHARS: usize = 65_536;

pub(crate) fn migrate(connection: &Connection) -> Result<(), StoreError> {
    connection.execute_batch(
        "CREATE VIRTUAL TABLE message_search USING fts5(body, tokenize='trigram');
         CREATE TRIGGER message_search_delete AFTER DELETE ON messages BEGIN
             DELETE FROM message_search WHERE rowid = OLD.rowid;
         END;
         CREATE TRIGGER message_search_draft AFTER UPDATE OF streaming ON messages
             WHEN OLD.streaming = 0 AND NEW.streaming = 1 BEGIN
             DELETE FROM message_search WHERE rowid = OLD.rowid;
         END;",
    )?;
    rebuild(connection)
}

pub(crate) fn rebuild(connection: &Connection) -> Result<(), StoreError> {
    connection.execute("DELETE FROM message_search", [])?;
    let mut read = connection
        .prepare("SELECT rowid, content_json FROM messages WHERE streaming = 0 ORDER BY rowid")?;
    let mut write = connection.prepare("INSERT INTO message_search(rowid, body) VALUES(?1, ?2)")?;
    let mut rows = read.query([])?;
    while let Some(row) = rows.next()? {
        let content: MessageContent = serde_json::from_str(&row.get::<_, String>(1)?)?;
        let (text, _) = body(&content);
        if !text.is_empty() {
            write.execute(params![row.get::<_, i64>(0)?, text])?;
        }
    }
    Ok(())
}

pub(crate) fn update(
    connection: &Connection,
    rowid: i64,
    content: &MessageContent,
) -> Result<(), StoreError> {
    let (text, _) = body(content);
    if text.is_empty() {
        connection.execute("DELETE FROM message_search WHERE rowid = ?1", [rowid])?;
    } else {
        connection.execute(
            "INSERT OR REPLACE INTO message_search(rowid, body) VALUES(?1, ?2)",
            params![rowid, text],
        )?;
    }
    Ok(())
}

fn body(content: &MessageContent) -> (String, bool) {
    let mut output = String::new();
    let mut remaining = MAX_BODY_CHARS;
    let mut append = |chunk: &str| {
        if chunk.len() <= remaining && chunk.is_ascii() {
            output.push_str(chunk);
            remaining -= chunk.len();
            return true;
        }
        for character in chunk.chars() {
            if remaining == 0 {
                return false;
            }
            output.push(character);
            remaining -= 1;
        }
        true
    };
    let complete = match content {
        MessageContent::Text(text) => append(text),
        MessageContent::Blocks(blocks) => blocks.iter().all(|block| match block {
            ContentBlock::Text { text } => append(text),
            _ => true,
        }),
    };
    (output, !complete)
}

impl Store {
    pub fn search_messages(&self, query: &str) -> Result<Vec<MessageSearchHit>, StoreError> {
        let _permit = match self.message_search.try_lock() {
            Ok(permit) => permit,
            Err(TryLockError::WouldBlock) => {
                return Err(StoreError::Conflict(
                    "Message search is busy. Try again.".into(),
                ));
            }
            Err(TryLockError::Poisoned(_)) => return Err(StoreError::Closed),
        };
        let mut connection = read_connection(self.path())?;
        let deadline = Instant::now() + Duration::from_secs(2);
        connection.progress_handler(5_000, Some(move || Instant::now() >= deadline))?;
        search(&connection, query)
    }

    pub fn search_message(
        &self,
        thread_id: &str,
        message_id: &str,
    ) -> Result<Option<SearchMessage>, StoreError> {
        let connection = read_connection(self.path())?;
        let result = connection.query_row(
            "SELECT message.role, message.at_ms, message.content_json
             FROM messages AS message JOIN threads AS thread ON thread.id = message.thread_id
             WHERE thread.id = ?1 AND message.id = ?2 AND message.streaming = 0 AND thread.deleted_at_ms IS NULL",
            params![thread_id, message_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get::<_, String>(2)?)),
        ).optional()?;
        result
            .map(|(role, at_ms, content)| {
                let (body, truncated) = body(&serde_json::from_str(&content)?);
                Ok(SearchMessage {
                    role,
                    body,
                    at_ms,
                    truncated,
                })
            })
            .transpose()
    }
}

fn read_connection(path: &Path) -> Result<Connection, StoreError> {
    Ok(Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_ONLY,
    )?)
}

fn search(connection: &Connection, query: &str) -> Result<Vec<MessageSearchHit>, StoreError> {
    let phrase = format!("\"{}\"", query.replace('"', "\"\""));
    let mut statement = connection.prepare(
        "SELECT message.thread_id, message.id, thread.title, project.label, message.at_ms,
                substr(snippet(message_search, 0, '', '', '…', 48), 1, 300)
         FROM message_search
         JOIN messages AS message ON message.rowid = message_search.rowid
         JOIN threads AS thread ON thread.id = message.thread_id
         JOIN projects AS project ON project.id = thread.project_id
         WHERE message_search MATCH ?1 AND thread.deleted_at_ms IS NULL
         ORDER BY message_search.rowid DESC
         LIMIT 32",
    )?;
    let hits = statement.query_map([phrase], |row| {
        Ok(MessageSearchHit {
            thread_id: row.get(0)?,
            message_id: row.get(1)?,
            title: row.get(2)?,
            project: row.get(3)?,
            at_ms: row.get(4)?,
            snippet: row.get(5)?,
        })
    })?;
    Ok(hits.collect::<Result<Vec<_>, _>>()?)
}
