package main

import (
	"log"
	"os"
)

var logger = log.New(os.Stdout, "[registration-service] ", log.LstdFlags)
