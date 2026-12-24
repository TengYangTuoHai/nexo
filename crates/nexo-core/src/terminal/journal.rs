use super::{HANGUP_EXIT, HISTORY_BYTES, History, Output, PAGE_BYTES, Size};
use crate::platform;
use std::fs::{File, OpenOptions};
use std::io::{self, BufReader, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

const MAGIC: &[u8; 4] = b"NXT1";
const COMPACT_AT: usize = 2 * HISTORY_BYTES;
const EXIT_CODE_OFFSET: u64 = 4;
const RUNNING: u32 = u32::MAX;

pub struct Archive {
    path: PathBuf,
    history: OnceLock<Result<History, String>>,
    exit_code: u32,
}

impl Archive {
    pub fn new(path: PathBuf) -> Self {
        let exit_code = File::open(&path)
            .and_then(|mut file| read_header(&mut file))
            .ok()
            .and_then(|history| history.exit_code)
            .unwrap_or(HANGUP_EXIT);
        Self {
            path,
            history: OnceLock::new(),
            exit_code,
        }
    }

    pub fn read(&self, cursor: Option<u64>) -> Result<Output, String> {
        let history = self.history.get_or_init(|| {
            load(&self.path)
                .map(|mut history| {
                    history.exit_code.get_or_insert(self.exit_code);
                    history
                })
                .map_err(|error| error.to_string())
        });
        history
            .as_ref()
            .map(|history| history.page(cursor))
            .map_err(Clone::clone)
    }

    pub fn exit_code(&self) -> u32 {
        self.exit_code
    }
}

pub(super) struct Journal {
    path: PathBuf,
    file: Option<File>,
    bytes: usize,
}

pub(super) struct Snapshot {
    start: u64,
    size: Size,
    chunks: Vec<(Size, String)>,
}

impl Snapshot {
    pub(super) fn capture(history: &History) -> Self {
        let chunks = history
            .chunks
            .iter()
            .map(|chunk| {
                let skip = history.start.saturating_sub(chunk.offset) as usize;
                (chunk.size, chunk.text[skip..].to_owned())
            })
            .collect();
        Self {
            start: history.start,
            size: history.size,
            chunks,
        }
    }
}

impl Journal {
    pub(super) fn create(path: &Path, size: Size) -> io::Result<Self> {
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        platform::private_mode(&mut options, 0o600);
        let mut file = options.open(path)?;
        header(&mut file, 0, size)?;
        Ok(Self {
            path: path.to_owned(),
            file: Some(file),
            bytes: 0,
        })
    }

    pub(super) fn append(&mut self, size: Size, text: &str) -> io::Result<bool> {
        let file = self
            .file
            .as_mut()
            .ok_or_else(|| io::Error::other("terminal journal is closed"))?;
        self.bytes += record(file, size, text)?;
        Ok(self.bytes >= COMPACT_AT)
    }

    pub(super) fn compact(&mut self, snapshot: Snapshot) -> io::Result<()> {
        let mut next = tempfile::NamedTempFile::new_in(self.path.parent().unwrap())?;
        header(next.as_file_mut(), snapshot.start, snapshot.size)?;
        let mut bytes = 0;
        for (size, text) in snapshot.chunks {
            bytes += record(next.as_file_mut(), size, &text)?;
        }
        // Windows cannot replace a file that is still open by another handle;
        // dropping ours first is also safe on Unix, and a failed persist leaves
        // the journal without a file, which `publish` treats as a lost journal.
        self.file = None;
        self.file = Some(next.persist(&self.path)?);
        self.bytes = bytes;
        Ok(())
    }

    pub(super) fn finish(&mut self, exit_code: u32) {
        let Some(file) = self.file.as_mut() else {
            return;
        };
        let result = file
            .seek(SeekFrom::Start(EXIT_CODE_OFFSET))
            .and_then(|_| file.write_all(&exit_code.to_le_bytes()));
        if let Err(error) = result {
            eprintln!("could not save terminal exit status: {error}");
        }
    }
}

fn header(file: &mut File, start: u64, size: Size) -> io::Result<()> {
    file.write_all(MAGIC)?;
    file.write_all(&RUNNING.to_le_bytes())?;
    file.write_all(&start.to_le_bytes())?;
    file.write_all(&size.cols.to_le_bytes())?;
    file.write_all(&size.rows.to_le_bytes())
}

fn record(file: &mut File, size: Size, text: &str) -> io::Result<usize> {
    let mut frame = [0u8; 8];
    frame[..4].copy_from_slice(&(text.len() as u32).to_le_bytes());
    frame[4..6].copy_from_slice(&size.cols.to_le_bytes());
    frame[6..].copy_from_slice(&size.rows.to_le_bytes());
    let payload = text.as_bytes();
    let total = frame.len() + payload.len();
    let mut written = 0;
    while written < total {
        let n = if written < frame.len() {
            let slices = [
                io::IoSlice::new(&frame[written..]),
                io::IoSlice::new(payload),
            ];
            file.write_vectored(&slices)
        } else {
            file.write(&payload[written - frame.len()..])
        };
        match n {
            Ok(0) => {
                return Err(io::Error::new(
                    io::ErrorKind::WriteZero,
                    "failed to write whole terminal frame",
                ));
            }
            Ok(count) => written += count,
            Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
            Err(error) => return Err(error),
        }
    }
    Ok(total)
}

fn load(path: &Path) -> io::Result<History> {
    let file = File::open(path)?;
    let mut input = BufReader::new(file.take((COMPACT_AT + 4 * PAGE_BYTES) as u64));
    let mut history = read_header(&mut input)?;
    let mut frame = [0; 8];
    while read_record(&mut input, &mut frame)? {
        let length = u32::from_le_bytes(frame[..4].try_into().unwrap());
        let size = Size {
            cols: u16::from_le_bytes(frame[4..6].try_into().unwrap()),
            rows: u16::from_le_bytes(frame[6..].try_into().unwrap()),
        };
        if !size.valid() || length as usize > 3 * (PAGE_BYTES + 4) {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "invalid terminal frame",
            ));
        }
        let mut text = vec![0; length as usize];
        if !read_record(&mut input, &mut text)? {
            break;
        }
        history.size = size;
        history.append(String::from_utf8(text).map_err(io::Error::other)?);
    }
    Ok(history)
}

fn read_header(input: &mut impl Read) -> io::Result<History> {
    let mut header = [0; 20];
    input.read_exact(&mut header)?;
    let exit_code = u32::from_le_bytes(header[4..8].try_into().unwrap());
    let start = u64::from_le_bytes(header[8..16].try_into().unwrap());
    let size = Size {
        cols: u16::from_le_bytes(header[16..18].try_into().unwrap()),
        rows: u16::from_le_bytes(header[18..].try_into().unwrap()),
    };
    if &header[..4] != MAGIC || !size.valid() || start > u64::MAX - (COMPACT_AT * 2) as u64 {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "invalid terminal journal",
        ));
    }
    Ok(History {
        start,
        end: start,
        size,
        exit_code: (exit_code != RUNNING).then_some(exit_code),
        ..History::default()
    })
}

fn read_record(input: &mut impl Read, bytes: &mut [u8]) -> io::Result<bool> {
    match input.read_exact(bytes) {
        Ok(()) => Ok(true),
        Err(error) if error.kind() == io::ErrorKind::UnexpectedEof => Ok(false),
        Err(error) => Err(error),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reopens_complete_records_after_a_partial_write() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("terminal");
        let mut journal = Journal::create(&path, Size::INITIAL).unwrap();
        let resized = Size { cols: 47, rows: 18 };
        journal.append(Size::INITIAL, "first\n").unwrap();
        journal.append(resized, "").unwrap();
        journal.append(Size::INITIAL, "second ⛄\n").unwrap();
        journal
            .file
            .as_mut()
            .unwrap()
            .write_all(&[20, 0, 0, 0, 47, 0, 18, 0, b'p'])
            .unwrap();
        drop(journal);

        let archive = Archive::new(path);
        let first = archive.read(None).unwrap();
        assert_eq!(
            (first.data.as_str(), first.size, first.exit_code),
            ("first\n", Size::INITIAL, None)
        );
        let resize = archive.read(Some(first.cursor)).unwrap();
        assert_eq!(
            (resize.data.as_str(), resize.size, resize.cursor),
            ("", resized, first.cursor + 1)
        );
        let second = archive.read(Some(resize.cursor)).unwrap();
        assert_eq!(
            (second.data.as_str(), second.size, second.exit_code),
            ("second ⛄\n", Size::INITIAL, Some(HANGUP_EXIT))
        );
    }

    #[test]
    fn compaction_keeps_the_original_cursor_and_exit_status() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("terminal");
        let mut journal = Journal::create(&path, Size::INITIAL).unwrap();
        let mut history = History::default();
        history.append("before\n".repeat(super::super::HISTORY_LINES + 1));
        let start = history.start;
        let end = history.end;
        journal.compact(Snapshot::capture(&history)).unwrap();
        journal.finish(7);
        let restored = load(&path).unwrap();
        assert_eq!(
            (restored.start, restored.end, restored.exit_code),
            (start, end, Some(7))
        );
    }
}
