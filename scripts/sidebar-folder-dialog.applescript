-- Drive only the isolated test host's real NSOpenPanel, never another app.
on run arguments
    set hostPid to (item 1 of arguments) as integer
    set operation to item 2 of arguments
    set folderPath to item 3 of arguments
    tell application "System Events"
        tell (first process whose unix id is hostPid)
            set frontmost to true
            repeat 10 times
                if frontmost then exit repeat
                delay 0.05
            end repeat
            if not frontmost then error "The isolated test host could not take keyboard focus."
            set chooserWindow to missing value
            repeat with candidateWindow in windows
                if exists sheet 1 of candidateWindow then
                    set chooserWindow to candidateWindow
                    exit repeat
                end if
            end repeat
            if chooserWindow is missing value then error "No native directory chooser in the test host."
            if operation is "cancel" then
                click button "Cancel" of splitter group 1 of sheet 1 of chooserWindow
                return "cancelled"
            end if
            keystroke "g" using {command down, shift down}
            delay 0.4
            keystroke folderPath
            key code 36
            delay 0.5
            click button "Add project" of splitter group 1 of sheet 1 of chooserWindow
            return "selected"
        end tell
    end tell
end run
