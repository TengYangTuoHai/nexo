/** User-message files, in dsh's wrapping attachment row. */

import { View } from "nsh";
import type { MessageFile } from "./threads";
import { FileCard } from "./fileCard";

export function UserFileGallery(props: { files: readonly MessageFile[] }) {
  return (
    <View
      testID="turn-files"
      style={{
        maxWidth: "100%",
        flexDirection: "row",
        flexWrap: "wrap",
        justifyContent: "flex-end",
        gap: 8,
      }}
    >
      <Each of={props.files} key={(file, index) => `${file.path ?? file.name}:${index}`}>
        {(file, index) => (
          <FileCard
            file={file()}
            testID={`turn-file-${index()}`}
            tooltip={file().path}
          />
        )}
      </Each>
    </View>
  );
}
