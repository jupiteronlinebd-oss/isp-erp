#!/bin/sh
case "$1" in
  *Username*github.com*) printf '%s\n' x-access-token ;;
  *Password*github.com*) cat "$CREDENTIALS_DIRECTORY/github-read" ;;
  *) exit 1 ;;
esac
